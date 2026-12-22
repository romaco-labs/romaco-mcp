import type {
  ChartCommand,
  ChartIdentity,
  ChartIdentityV2,
  ReplaceDrawingGroupCommand,
} from '../../domain/chart/model.js';
import type { ChartDrawingJournalPort } from './chartDrawingJournal.js';
import type { ChartJournalPort } from './chartJournal.js';

export type ReplayableChartCommand = Extract<
  ChartCommand,
  { action: 'addIndicator' | 'addDrawing' | 'addAlert' }
>;

export interface DesiredChartEntry<Command> {
  /** Stable logical entry identity; remove + re-add always allocates a new id. */
  entryId: string;
  /** CAS version for in-place slot updates such as atomic group replacement. */
  entryVersion: number;
  command: Command;
  identity: ChartIdentityV2;
  resourceIds: readonly string[];
}

export interface ChartDesiredStateSnapshot {
  indicators: readonly DesiredChartEntry<Extract<ChartCommand, { action: 'addIndicator' }>>[];
  drawings: readonly DesiredChartEntry<Extract<ChartCommand, { action: 'addDrawing' }>>[];
  drawingGroups: readonly DesiredChartEntry<ReplaceDrawingGroupCommand>[];
  alerts: readonly DesiredChartEntry<Extract<ChartCommand, { action: 'addAlert' }>>[];
}

/**
 * Desired chart state owned by application workflows.
 *
 * Entries require complete chartId + symbol + timeframe + datasetId attribution.
 * Reconciliation treats legacy/incomplete entries as non-replayable and matches
 * all four fields before any host write.
 */
export interface ChartDesiredStatePort extends ChartJournalPort, ChartDrawingJournalPort {
  recordAlert(
    alert: Extract<ChartCommand, { action: 'addAlert' }>,
    identity: ChartIdentity,
    resourceId?: string,
  ): void;
  removeIndicator(
    identity: ChartIdentity,
    resourceId: string,
    indicatorType: string,
    params?: readonly number[],
  ): void;
  removeAlert(
    identity: ChartIdentity,
    resourceId: string,
    price: number,
    direction: 'above' | 'below' | 'cross',
  ): void;
  structuralRevision(): number;
  snapshot(): ChartDesiredStateSnapshot;
  bindReplayedResources(
    entryId: string,
    entryVersion: number,
    resourceIds: readonly string[],
  ): boolean;
}
