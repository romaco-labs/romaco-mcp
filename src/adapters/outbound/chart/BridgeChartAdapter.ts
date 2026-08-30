import {
  ChartMutationPreflightError,
  type ChartPort,
  type ChartCommandOptions,
  type ChartContextOptions,
} from '../../../application/ports/chart.js';
import type {
  ChartCapabilities,
  ChartCommand,
  ChartCommandResult,
  ChartContext,
  ChartIdentity,
  ChartIdentityV2,
  ChartSnapshot,
  ReplaceDrawingGroupCommand,
} from '../../../domain/chart/model.js';
import {
  requireChartIdentityV2,
  sameChartIdentityV2,
} from '../../../domain/chart/model.js';
import type {
  BridgeExpectedIdentity,
  BridgeReadyBindingV2,
} from './bridgeProtocol.js';
import {
  mapChartCapabilities,
  mapChartContext,
  mapChartIdentity,
} from './mapChartContext.js';

export interface BridgeTransport {
  readonly isConnected: boolean;
  readonly chartId: string | null;
  readonly binding?: BridgeReadyBindingV2 | null;
  getContext(includeCandles?: boolean): Promise<unknown>;
  executeAction(action: unknown): Promise<unknown>;
  captureSnapshot(format?: 'png' | 'jpeg'): Promise<string>;
}

interface ActionResultLike {
  success: boolean;
  error?: string;
  data?: unknown;
}

export class ChartActionRejectedError extends Error {
  constructor(
    message: string,
    readonly result: ActionResultLike,
  ) {
    super(message);
    this.name = 'ChartActionRejectedError';
  }
}

function parseActionResult(value: unknown): ActionResultLike {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid chart ActionResult payload.');
  }
  const result = value as Record<string, unknown>;
  if (typeof result.success !== 'boolean') throw new Error('Invalid chart ActionResult.success.');
  if (result.error !== undefined && typeof result.error !== 'string') {
    throw new Error('Invalid chart ActionResult.error.');
  }
  return { success: result.success, error: result.error as string | undefined, data: result.data };
}

function extractResourceIds(result: ActionResultLike): string[] {
  const data = result.data as Record<string, unknown> | undefined;
  if (!data) return [];
  const ids: string[] = [];
  if (typeof data.indicatorId === 'string') ids.push(data.indicatorId);
  if (typeof data.drawingId === 'string') ids.push(data.drawingId);
  const alert = data.alert as Record<string, unknown> | undefined;
  if (typeof alert?.id === 'string') ids.push(alert.id);
  if (Array.isArray(data.drawingIds)) {
    ids.push(...data.drawingIds.filter((id): id is string => typeof id === 'string'));
  }
  return ids;
}

function requireSuccess(value: unknown): ChartCommandResult {
  const result = parseActionResult(value);
  if (!result.success) {
    throw new ChartActionRejectedError(result.error ?? 'Chart action failed.', result);
  }
  return { ...result, resourceIds: extractResourceIds(result) };
}

function identityMismatch(expected: ChartIdentityV2, actual: ChartIdentityV2): Error {
  if (expected.chartId !== actual.chartId) {
    return new Error(`Chart identity mismatch: expected ${expected.chartId}, got ${actual.chartId}.`);
  }
  if (expected.symbol !== actual.symbol) {
    return new Error(`Chart symbol mismatch: expected ${expected.symbol}, got ${actual.symbol}.`);
  }
  if (expected.timeframe !== actual.timeframe) {
    return new Error(`Chart timeframe mismatch: expected ${expected.timeframe}, got ${actual.timeframe}.`);
  }
  return new Error(`Chart dataset mismatch: expected ${expected.datasetId}, got ${actual.datasetId}.`);
}

function assertIdentity(expected: ChartIdentity, actual: ChartIdentity): ChartIdentityV2 {
  const exactExpected = requireChartIdentityV2(expected, 'Expected chart identity');
  const exactActual = requireChartIdentityV2(actual, 'Live chart identity');
  if (!sameChartIdentityV2(exactExpected, exactActual)) {
    throw identityMismatch(exactExpected, exactActual);
  }
  return exactExpected;
}

function toBridgeExpectedIdentity(identity: ChartIdentityV2): BridgeExpectedIdentity {
  return {
    chartId: identity.chartId,
    symbol: identity.symbol,
    resolution: identity.timeframe,
    datasetId: identity.datasetId,
  };
}

function isChartMutation(command: ChartCommand): boolean {
  return command.action !== 'getIndicatorValues' && command.action !== 'listPanes';
}

function toAgentDrawingInput(drawing: ReplaceDrawingGroupCommand['drawings'][number]) {
  return {
    drawingType: drawing.drawingType,
    points: drawing.points,
    label: drawing.label,
    style: drawing.style,
    paneId: drawing.paneId,
  };
}

export class BridgeChartAdapter implements ChartPort {
  constructor(private readonly transport: BridgeTransport) {}

  isConnected(): boolean {
    return this.transport.isConnected;
  }

  async getCapabilities(): Promise<ChartCapabilities | null> {
    if (!this.transport.binding) return null;
    const chartId = this.requireChartId();
    const raw = await this.transport.getContext(false);
    return this.validateFreshBinding(
      mapChartIdentity(chartId, raw),
      mapChartCapabilities(raw),
    ) ?? null;
  }

  async getIdentity(): Promise<ChartIdentity> {
    const chartId = this.requireChartId();
    const raw = await this.transport.getContext(false);
    const identity = mapChartIdentity(chartId, raw);
    if (this.transport.binding) this.validateFreshBinding(identity, mapChartCapabilities(raw));
    return identity;
  }

  async getContext(options: ChartContextOptions = {}): Promise<ChartContext> {
    const chartId = this.requireChartId();
    const raw = await this.transport.getContext(options.includeCandles ?? true);
    const context = mapChartContext(chartId, raw);
    return {
      ...context,
      capabilities: this.transport.binding
        ? this.validateFreshBinding(context.identity, context.capabilities)
        : undefined,
    };
  }

  async execute(
    command: ChartCommand,
    options: ChartCommandOptions = {},
  ): Promise<ChartCommandResult> {
    const expectedIdentity = options.expectedIdentity;
    let exactExpected: ChartIdentityV2 | null = null;
    if (isChartMutation(command)) {
      exactExpected = await this.prepareMutation(expectedIdentity);
    } else if (expectedIdentity) {
      exactExpected = assertIdentity(expectedIdentity, (await this.readHostBinding()).identity);
    }
    return requireSuccess(await this.transport.executeAction({
      ...command,
      ...(exactExpected
        ? { expectedIdentity: toBridgeExpectedIdentity(exactExpected) }
        : {}),
    }));
  }

  async replaceDrawingGroup(command: ReplaceDrawingGroupCommand): Promise<ChartCommandResult> {
    const exactExpected = await this.prepareMutation(command.expectedIdentity);
    return requireSuccess(await this.transport.executeAction({
      action: 'replaceAgentDrawingGroup',
      groupId: command.groupId,
      idempotencyKey: command.idempotencyKey,
      expectedIdentity: toBridgeExpectedIdentity(exactExpected),
      drawings: command.drawings.map(toAgentDrawingInput),
    }));
  }

  async captureSnapshot(format: 'png' | 'jpeg'): Promise<ChartSnapshot> {
    return { format, dataUrl: await this.transport.captureSnapshot(format) };
  }

  private requireChartId(): string {
    const chartId = this.transport.chartId;
    if (!chartId) throw new Error('No chart identity announced. Wait for McpBridge ready.');
    return chartId;
  }

  private async prepareMutation(expectedIdentity: ChartIdentity | undefined): Promise<ChartIdentityV2> {
    try {
      const host = await this.readHostBinding();
      this.requireStateV2Capability(host.capabilities);
      if (!expectedIdentity) {
        throw new Error('Chart mutation requires expected chart identity.');
      }
      return assertIdentity(expectedIdentity, host.identity);
    } catch (cause) {
      throw new ChartMutationPreflightError(
        cause instanceof Error ? cause.message : 'Chart mutation preflight failed.',
        cause,
      );
    }
  }

  private async readHostBinding(): Promise<{
    identity: ChartIdentity;
    capabilities: ChartCapabilities | undefined;
  }> {
    const chartId = this.requireChartId();
    const announced = this.transport.binding;
    if (!announced) {
      throw new Error('Chart mutation requires authenticated state v2 pairing.');
    }
    const raw = await this.transport.getContext(false);
    const identity = mapChartIdentity(chartId, raw);
    return {
      identity,
      capabilities: this.validateFreshBinding(identity, mapChartCapabilities(raw)),
    };
  }

  private validateFreshBinding(
    identity: ChartIdentity,
    capabilities: ChartCapabilities | undefined,
  ): ChartCapabilities | undefined {
    const announced = this.transport.binding;
    if (!announced) return undefined;
    assertIdentity(mapChartIdentity(announced.chartId, announced), identity);
    return capabilities?.chartStateVersion === announced.capabilities.chartStateVersion
      ? capabilities
      : undefined;
  }

  private requireStateV2Capability(capabilities: ChartCapabilities | undefined): void {
    if (capabilities?.chartStateVersion !== 2) {
      throw new Error('Chart host lacks required chartStateVersion:2 capability.');
    }
  }
}
