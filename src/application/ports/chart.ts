import type {
  ChartCommand,
  ChartCommandResult,
  ChartContext,
  ChartCapabilities,
  ChartIdentity,
  ChartSnapshot,
  ReplaceDrawingGroupCommand,
} from '../../domain/chart/model.js';

export interface ChartContextOptions {
  includeCandles?: boolean;
}

export interface ChartCommandOptions {
  expectedIdentity?: ChartIdentity;
  idempotencyKey?: string;
}

/** Mutation rejected before any command reached chart host. Safe to retry after context refresh. */
export class ChartMutationPreflightError extends Error {
  readonly cause: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ChartMutationPreflightError';
    this.cause = cause;
  }
}

export interface ChartPort {
  isConnected(): boolean;
  /** Missing means legacy/unknown host and must fail closed for V2 writes/replay. */
  getCapabilities?(): Promise<ChartCapabilities | null>;
  getIdentity(): Promise<ChartIdentity>;
  getContext(options?: ChartContextOptions): Promise<ChartContext>;
  execute(command: ChartCommand, options?: ChartCommandOptions): Promise<ChartCommandResult>;
  replaceDrawingGroup(command: ReplaceDrawingGroupCommand): Promise<ChartCommandResult>;
  captureSnapshot(format: 'png' | 'jpeg'): Promise<ChartSnapshot>;
}
