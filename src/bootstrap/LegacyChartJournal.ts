import type { ChartJournalPort } from '../application/ports/chartJournal.js';
import type { ChartDrawingJournalPort } from '../application/ports/chartDrawingJournal.js';
import type {
  ChartDesiredStatePort,
  ChartDesiredStateSnapshot,
  ReplayableChartCommand,
} from '../application/ports/chartDesiredState.js';
import type { ChartPresetIndicator } from '../application/ports/chartPresetCatalog.js';
import type { ChartIdentity } from '../domain/chart/model.js';
import type { ChartCommand } from '../domain/chart/model.js';
import { ChartStateJournal, chartState } from '../chartState.js';

function hasReplayIdentity(identity: ChartIdentity | undefined): identity is ChartIdentity & {
  symbol: string;
  timeframe: NonNullable<ChartIdentity['timeframe']>;
} {
  return Boolean(identity?.chartId && identity.symbol && identity.timeframe);
}

export class LegacyChartJournal implements ChartJournalPort, ChartDrawingJournalPort, ChartDesiredStatePort {
  constructor(private readonly state: ChartStateJournal = chartState) {}

  recordIndicator(
    indicator: ChartPresetIndicator,
    identity: ChartIdentity,
    resourceId?: string,
  ): void {
    this.state.recordIndicator(
      { action: 'addIndicator', indicatorType: indicator.type, params: indicator.params },
      identity,
      resourceId,
    );
  }

  recordDrawing(
    drawing: Extract<ChartCommand, { action: 'addDrawing' }>,
    identity: ChartIdentity,
    resourceId?: string,
  ): void {
    this.state.recordDrawing(drawing, identity, resourceId);
  }

  replaceDrawingGroup(
    groupId: string,
    drawings: readonly Extract<ChartCommand, { action: 'addDrawing' }>[],
    identity: ChartIdentity,
    idempotencyKey: string,
    resourceIds: readonly string[] = [],
  ): void {
    if (!identity.symbol || !identity.timeframe || !identity.datasetId) {
      throw new Error('Drawing journal identity requires chartId, symbol, timeframe, and datasetId.');
    }
    this.state.replaceDrawingGroup({
      action: 'replaceAgentDrawingGroup',
      groupId,
      idempotencyKey,
      expectedIdentity: {
        chartId: identity.chartId,
        symbol: identity.symbol,
        resolution: identity.timeframe,
        datasetId: identity.datasetId,
      },
      drawings: drawings.map(({ drawingType, points, label, style, paneId }) => ({
        drawingType,
        points,
        label,
        style,
        paneId,
      })),
    }, identity, resourceIds);
  }

  recordAlert(
    alert: Extract<ChartCommand, { action: 'addAlert' }>,
    identity: ChartIdentity,
    resourceId?: string,
  ): void {
    this.state.recordAlert(alert, identity, resourceId);
  }

  removeIndicator(
    identity: ChartIdentity,
    resourceId: string,
    indicatorType: string,
    params: readonly number[] = [],
  ): void {
    this.state.removeIndicator(identity, resourceId, indicatorType, [...params]);
  }

  removeAlert(
    identity: ChartIdentity,
    resourceId: string,
    price: number,
    direction: 'above' | 'below' | 'cross',
  ): void {
    this.state.removeAlert(identity, resourceId, price, direction);
  }

  structuralRevision(): number {
    return this.state.structuralRevision();
  }

  snapshot(): ChartDesiredStateSnapshot {
    const snapshot = this.state.snapshot();
    const direct = <Command extends ReplayableChartCommand>(entries: typeof snapshot.indicators) => (
      entries.flatMap((entry) => {
        if (!hasReplayIdentity(entry.identity)) return [];
        return [{
          entryId: entry.entryId,
          entryVersion: entry.entryVersion,
          command: entry.action as Command,
          identity: { ...entry.identity },
          resourceIds: entry.resourceId ? [entry.resourceId] : [],
        }];
      })
    );
    return {
      indicators: direct<Extract<ChartCommand, { action: 'addIndicator' }>>(snapshot.indicators),
      drawings: direct<Extract<ChartCommand, { action: 'addDrawing' }>>(snapshot.drawings),
      alerts: direct<Extract<ChartCommand, { action: 'addAlert' }>>(snapshot.alerts),
      drawingGroups: snapshot.drawingGroups.flatMap((entry) => {
        if (!hasReplayIdentity(entry.identity) || entry.action.action !== 'replaceAgentDrawingGroup') return [];
        return [{
          entryId: entry.entryId,
          entryVersion: entry.entryVersion,
          command: {
            groupId: entry.action.groupId,
            idempotencyKey: entry.action.idempotencyKey,
            expectedIdentity: { ...entry.identity },
            drawings: entry.action.drawings.map((drawing) => ({
              action: 'addDrawing' as const,
              groupId: entry.action.action === 'replaceAgentDrawingGroup' ? entry.action.groupId : undefined,
              ...drawing,
            })),
          },
          identity: { ...entry.identity },
          resourceIds: entry.resourceIds ?? [],
        }];
      }),
    };
  }

  bindReplayedResources(
    entryId: string,
    entryVersion: number,
    resourceIds: readonly string[],
  ): boolean {
    return this.state.bindEntryResources(entryId, entryVersion, resourceIds);
  }
}
