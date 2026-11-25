import { selectRecentPatterns } from '../../compression/patterns.js';
import { cachedDetectPatterns } from '../../compression/scanCache.js';
import type { PatternHit, PatternKind } from '../../compression/types.js';
import {
  requireChartIdentityV2,
  type ChartCommand,
  type ChartIdentityV2,
} from '../../domain/chart/model.js';
import {
  normalizeSymbol,
  type DatasetId,
  type Timeframe,
} from '../../domain/dataset/model.js';
import { ApplicationError } from '../errors.js';
import { mapPatternToDrawings, patternGroupId } from '../patternDrawings.js';
import type { ActiveDatasetSource } from '../ports/activeDatasetSource.js';
import type { ChartPort } from '../ports/chart.js';
import type { ChartJournalPort } from '../ports/chartJournal.js';

type AddDrawing = Extract<ChartCommand, { action: 'addDrawing' }>;

export interface DrawPatternInput {
  kind?: PatternKind;
  rank?: number;
}

export interface DrawPatternDatasetRef {
  datasetId: DatasetId;
  symbol: string;
  timeframe: Timeframe;
}

export type DrawPatternResult =
  | {
      outcome: 'no-pattern';
      dataset: DrawPatternDatasetRef;
      requestedKind?: PatternKind;
      drawings: readonly [];
      resourceIds: readonly [];
      failures: readonly [];
    }
  | {
      outcome: 'no-geometry';
      dataset: DrawPatternDatasetRef;
      pattern: PatternHit;
      chartIdentity: ChartIdentityV2;
      drawings: readonly [];
      resourceIds: readonly [];
      failures: readonly [];
    }
  | {
      outcome: 'drawn';
      dataset: DrawPatternDatasetRef;
      pattern: PatternHit;
      groupId: string;
      drawings: readonly AddDrawing[];
      chartIdentity: ChartIdentityV2;
      resourceIds: readonly string[];
      idempotencyKey: string;
      failures: readonly string[];
    };

export function mapDrawingWriteError(error: unknown): ApplicationError {
  if (error instanceof ApplicationError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/no chart|not connected|disconnected|wait for mcpbridge/i.test(message)) {
    return new ApplicationError('CHART_NOT_CONNECTED', message, {
      retryable: true,
      recovery: { action: 'connect_chart', instruction: 'Connect a matching State V2 chart through McpBridge, then retry.' },
      cause: error,
    });
  }
  if (/identity|symbol|timeframe|dataset|chartstateversion|state v2|capability/i.test(message)) {
    return new ApplicationError('CHART_CONTEXT_MISMATCH', message, {
      recovery: { action: 'match_chart_identity', instruction: 'Match chartId, symbol, timeframe, and datasetId before retrying.' },
      cause: error,
    });
  }
  return new ApplicationError('ACTION_DENIED', message, {
    recovery: { action: 'retry', instruction: 'Refresh matching chart state before deciding whether to retry.' },
    cause: error,
  });
}

export class DrawPatternUseCase {
  constructor(
    private readonly activeDataset: ActiveDatasetSource,
    private readonly chart: ChartPort,
    private readonly journal: ChartJournalPort,
  ) {}

  async execute(input: DrawPatternInput = {}): Promise<DrawPatternResult> {
    if (input.rank !== undefined && (!Number.isInteger(input.rank) || input.rank < 0)) {
      throw new ApplicationError('INVALID_ARGUMENT', 'Pattern rank must be a non-negative integer.', {
        recovery: { action: 'change_input', instruction: 'Use rank 0 for the strongest matching recent pattern.' },
      });
    }

    const loaded = this.activeDataset.read();
    if (!loaded) {
      throw new ApplicationError(
        'SESSION_NOT_LOADED',
        'No candle data loaded. Call romaco_load_candles first with source, symbol, and timeframe.',
        { recovery: { action: 'load_dataset', instruction: 'Load candles before drawing a detected pattern.' } },
      );
    }
    if (!loaded.datasetId) {
      throw new ApplicationError(
        'DATASET_NOT_FOUND',
        'Loaded candles lack datasetId. Reload through the V2 dataset workflow before drawing.',
        { recovery: { action: 'load_dataset', instruction: 'Reload candles to establish an exact datasetId.' } },
      );
    }
    if (loaded.candles.length === 0) {
      throw new ApplicationError('EMPTY_DATASET', 'Loaded dataset has no candles.', {
        recovery: { action: 'load_dataset', instruction: 'Load a non-empty candle dataset before drawing.' },
      });
    }

    // Capture data + identity before any await. Concurrent session switches cannot
    // pair earlier geometry with a later chart binding.
    const datasetRef: DrawPatternDatasetRef = {
      datasetId: loaded.datasetId,
      symbol: normalizeSymbol(loaded.symbol),
      timeframe: loaded.timeframe,
    };
    const dataset = {
      ...datasetRef,
      candles: loaded.candles.map((candle) => ({ ...candle })),
    } as const;
    const detected = cachedDetectPatterns(dataset.candles);
    const recent = selectRecentPatterns(
      detected,
      dataset.candles[0].timestamp,
      dataset.candles[dataset.candles.length - 1].timestamp,
    );
    const matching = (input.kind
      ? recent.filter((pattern) => pattern.kind === input.kind)
      : [...recent]
    ).sort((left, right) => right.confidence - left.confidence);
    const pattern = matching[input.rank ?? 0];
    if (!pattern) {
      return {
        outcome: 'no-pattern',
        dataset: datasetRef,
        ...(input.kind ? { requestedKind: input.kind } : {}),
        drawings: [],
        resourceIds: [],
        failures: [],
      };
    }

    let context;
    try {
      context = await this.chart.getContext({ includeCandles: true });
    } catch (error) {
      throw mapDrawingWriteError(error);
    }

    let identity: ChartIdentityV2;
    try {
      identity = requireChartIdentityV2(context.identity, 'Live chart identity');
    } catch (error) {
      throw new ApplicationError('CHART_NOT_READY', 'Live chart identity requires chartId, symbol, timeframe, and datasetId.', {
        retryable: true,
        recovery: { action: 'connect_chart', instruction: 'Bind a complete State V2 identity in McpBridge, then retry.' },
        cause: error,
      });
    }

    if (
      identity.symbol !== dataset.symbol
      || identity.timeframe !== dataset.timeframe
      || identity.datasetId !== dataset.datasetId
    ) {
      throw new ApplicationError(
        'CHART_CONTEXT_MISMATCH',
        `Live chart identity does not match loaded dataset ${dataset.datasetId}.`,
        { recovery: { action: 'match_chart_identity', instruction: 'Load the exact dataset in chart before drawing.' } },
      );
    }

    const visible = context.visibleCandles ?? [];
    const chartTimestamp = visible[0]?.timestamp;
    if (visible.length === 0 || !Number.isFinite(chartTimestamp)) {
      throw new ApplicationError(
        'CHART_NOT_READY',
        'romaco_draw_pattern: the chart has no visible candles to anchor on. Load a symbol in the chart first.',
        { retryable: true, recovery: { action: 'connect_chart', instruction: 'Load visible candles on the matching chart.' } },
      );
    }

    const tsScale = chartTimestamp > 1e12 && dataset.candles[0].timestamp < 1e11 ? 1000 : 1;
    const groupId = patternGroupId(pattern.kind);
    const drawings = mapPatternToDrawings(pattern, tsScale, groupId);
    if (drawings.length === 0) {
      return {
        outcome: 'no-geometry',
        dataset: datasetRef,
        pattern,
        chartIdentity: identity,
        drawings: [],
        resourceIds: [],
        failures: [],
      };
    }

    const firstHitTs = Math.min(...pattern.points.map((point) => point.ts));
    const lastHitTs = Math.max(...pattern.points.map((point) => point.ts));
    const idempotencyKey = `${groupId}:${pattern.kind}:${firstHitTs}:${lastHitTs}:${tsScale}`;
    let replaced;
    try {
      replaced = await this.chart.replaceDrawingGroup({
        groupId,
        drawings,
        expectedIdentity: identity,
        idempotencyKey,
      });
    } catch (error) {
      throw mapDrawingWriteError(error);
    }
    if (!replaced.success) {
      throw new ApplicationError('ACTION_DENIED', replaced.error ?? 'Chart rejected atomic pattern replacement.', {
        recovery: { action: 'retry', instruction: 'Refresh matching chart state before deciding whether to retry.' },
      });
    }
    const resourceIds = [...(replaced.resourceIds ?? [])];
    this.journal.replaceDrawingGroup(groupId, drawings, identity, idempotencyKey, resourceIds);

    let visibleLow = Infinity;
    let visibleHigh = -Infinity;
    for (const candle of visible) {
      if (Number.isFinite(candle.low) && candle.low < visibleLow) visibleLow = candle.low;
      if (Number.isFinite(candle.high) && candle.high > visibleHigh) visibleHigh = candle.high;
    }
    const failures: string[] = [];
    if (Number.isFinite(visibleLow) && Number.isFinite(visibleHigh) && visibleHigh > visibleLow) {
      const levels = [pattern.target_price, pattern.invalidation_price].filter(
        (value): value is number => value !== undefined && Number.isFinite(value),
      );
      if (levels.length > 0) {
        const requiredLow = Math.min(visibleLow, ...levels);
        const requiredHigh = Math.max(visibleHigh, ...levels);
        if (requiredLow < visibleLow || requiredHigh > visibleHigh) {
          const padding = (requiredHigh - requiredLow) * 0.04;
          try {
            const pinned = await this.chart.execute(
              { action: 'setPriceRange', min: requiredLow - padding, max: requiredHigh + padding },
              { expectedIdentity: identity },
            );
            if (!pinned.success) failures.push('price-range-pin');
          } catch {
            failures.push('price-range-pin');
          }
        }
      }
    }

    return {
      outcome: 'drawn',
      dataset: datasetRef,
      pattern,
      groupId,
      drawings,
      chartIdentity: identity,
      resourceIds,
      idempotencyKey,
      failures,
    };
  }
}
