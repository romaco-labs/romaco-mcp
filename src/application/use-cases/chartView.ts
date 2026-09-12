import { ApplicationError } from '../errors.js';
import type { ChartPort } from '../ports/chart.js';
import {
  requireChartIdentityV2,
  type ChartCommand,
  type ChartIdentityV2,
} from '../../domain/chart/model.js';

export type ZoomDirection = 'in' | 'out';

export interface ZoomChartInput {
  direction: ZoomDirection;
  factor?: number;
}

export interface ZoomChartResult {
  identity: ChartIdentityV2;
  direction: ZoomDirection;
  factor: number;
  zoomLevel: number | null;
}

export interface ResetChartViewResult {
  identity: ChartIdentityV2;
  reset: true;
  zoomLevel: number | null;
}

export interface GoToTimestampResult {
  identity: ChartIdentityV2;
  targetTimestamp: number;
  actualTimestamp: number | null;
  mode: 'viewport' | 'replay';
  hostData: unknown;
}

function zoomLevel(data: unknown): number | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const value = (data as Record<string, unknown>).zoomLevel;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function actualTimestamp(data: unknown): number | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const value = record.actualTimestamp ?? record.timestamp;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function timestampMode(data: unknown): 'viewport' | 'replay' {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'viewport';
  return (data as Record<string, unknown>).mode === 'replay' ? 'replay' : 'viewport';
}

function chartError(error: unknown): ApplicationError {
  if (error instanceof ApplicationError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/no chart|not connected|disconnected|wait for mcpbridge/i.test(message)) {
    return new ApplicationError('CHART_NOT_CONNECTED', message, {
      retryable: true,
      recovery: { action: 'connect_chart', instruction: 'Connect a State V2 chart through McpBridge, then retry.' },
      cause: error,
    });
  }
  if (/identity|symbol|timeframe|dataset|chartstateversion|state v2|capability/i.test(message)) {
    return new ApplicationError('CHART_CONTEXT_MISMATCH', message, {
      recovery: { action: 'match_chart_identity', instruction: 'Refresh exact chart identity before retrying.' },
      cause: error,
    });
  }
  return new ApplicationError('ACTION_DENIED', message, {
    recovery: { action: 'retry', instruction: 'Refresh chart state before deciding whether to retry.' },
    cause: error,
  });
}

export class ChartViewUseCase {
  constructor(private readonly chart: ChartPort) {}

  async zoom(input: ZoomChartInput): Promise<ZoomChartResult> {
    if (input.direction !== 'in' && input.direction !== 'out') {
      throw new ApplicationError('INVALID_ARGUMENT', 'Zoom direction must be in or out.', {
        recovery: { action: 'change_input', instruction: 'Use direction "in" or "out".' },
      });
    }
    if (
      input.factor !== undefined
      && (!Number.isFinite(input.factor) || input.factor < 1.05 || input.factor > 5)
    ) {
      throw new ApplicationError('INVALID_ARGUMENT', 'Zoom factor must be finite and between 1.05 and 5.', {
        recovery: { action: 'change_input', instruction: 'Use a zoom factor between 1.05 and 5.' },
      });
    }
    const identity = await this.requireIdentity();
    const command: ChartCommand = input.direction === 'in'
      ? { action: 'zoomIn', ...(input.factor === undefined ? {} : { factor: input.factor }) }
      : { action: 'zoomOut', ...(input.factor === undefined ? {} : { factor: input.factor }) };
    const result = await this.execute(command, identity, 'Chart rejected zoom operation.');
    return {
      identity,
      direction: input.direction,
      factor: input.factor ?? 1.5,
      zoomLevel: zoomLevel(result.data),
    };
  }

  async reset(): Promise<ResetChartViewResult> {
    const identity = await this.requireIdentity();
    const result = await this.execute({ action: 'resetView' }, identity, 'Chart rejected view reset.');
    return { identity, reset: true, zoomLevel: zoomLevel(result.data) };
  }

  async goToTimestamp(timestamp: number): Promise<GoToTimestampResult> {
    if (!Number.isFinite(timestamp)) {
      throw new ApplicationError('INVALID_ARGUMENT', 'Target timestamp must be finite.', {
        recovery: { action: 'change_input', instruction: 'Provide a finite timestamp in milliseconds.' },
      });
    }
    const identity = await this.requireIdentity();
    const result = await this.execute(
      { action: 'goToTimestamp', timestamp },
      identity,
      'Chart rejected timestamp navigation.',
    );
    return {
      identity,
      targetTimestamp: timestamp,
      actualTimestamp: actualTimestamp(result.data),
      mode: timestampMode(result.data),
      hostData: result.data,
    };
  }

  private async requireIdentity(): Promise<ChartIdentityV2> {
    let identity;
    try {
      identity = await this.chart.getIdentity();
    } catch (error) {
      throw chartError(error);
    }
    try {
      return requireChartIdentityV2(identity, 'Live chart identity');
    } catch (error) {
      throw new ApplicationError(
        'CHART_NOT_READY',
        'Live chart identity requires chartId, symbol, timeframe, and datasetId.',
        {
          retryable: true,
          recovery: { action: 'connect_chart', instruction: 'Bind a complete State V2 identity in McpBridge, then retry.' },
          cause: error,
        },
      );
    }
  }

  private async execute(
    command: ChartCommand,
    identity: ChartIdentityV2,
    fallback: string,
  ) {
    try {
      const result = await this.chart.execute(command, { expectedIdentity: identity });
      if (!result.success) {
        throw new ApplicationError('ACTION_DENIED', result.error ?? fallback, {
          recovery: { action: 'retry', instruction: 'Refresh chart state before deciding whether to retry.' },
        });
      }
      return result;
    } catch (error) {
      throw chartError(error);
    }
  }
}
