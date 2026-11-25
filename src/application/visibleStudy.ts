import { linregXY } from '../compression/fit.js';
import { findLevels } from '../compression/levels.js';
import { detectPatterns, selectRecentPatterns } from '../compression/patterns.js';
import { buildScanContext } from '../compression/scanContext.js';
import type { Candle, LevelDetail, PatternHit } from '../compression/types.js';
import type { ChartCommand } from '../domain/chart/model.js';
import { mapPatternToDrawings } from './patternDrawings.js';

export const VIEWPORT_STUDIES = ['resistance', 'fibonacci', 'channel', 'head_shoulders', 'cup_handle'] as const;
export type ViewportStudy = typeof VIEWPORT_STUDIES[number];
type Drawing = Extract<ChartCommand, { action: 'addDrawing' }>;

export interface VisibleStudy {
  study: ViewportStudy;
  method: string;
  pattern: PatternHit | null;
  levels: LevelDetail[];
  regression?: { coordinate: 'bar-index'; slopePerBar: number; r2: number };
  groupId: string;
  drawings: Drawing[];
}

function fitChannelEnvelope(candles: Candle[], result: VisibleStudy): void {
  result.method = 'No recent qualifying channel pattern. Fit closes by candle index and enclose visible highs and lows with parallel bounds.';
  if (candles.length < 5) return;
  const fit = linregXY(candles.map((_, i) => i), candles.map(candle => candle.close));
  const middle = (i: number) => fit.intercept + fit.slope * i;
  let lower = Infinity;
  let upper = -Infinity;
  candles.forEach((candle, i) => {
    lower = Math.min(lower, candle.low - middle(i));
    upper = Math.max(upper, candle.high - middle(i));
  });
  if (upper <= lower) return;
  const last = candles.length - 1;
  result.regression = { coordinate: 'bar-index', slopePerBar: fit.slope, r2: fit.r2 };
  result.drawings = [{
    action: 'addDrawing', drawingType: 'parallelChannel', groupId: result.groupId, label: 'Regression envelope',
    points: [
      { timestamp: candles[0].timestamp, price: middle(0) + lower },
      { timestamp: candles[last].timestamp, price: middle(last) + lower },
      { timestamp: candles[last].timestamp, price: middle(last) + upper },
    ],
  }];
}

/** Browser-safe analysis of one exact visible candle sequence. Anchor times retain the input unit. */
export function computeVisibleStudy(study: ViewportStudy, bars: readonly Candle[]): VisibleStudy {
  const candles = [...bars];
  const groupId = `romaco-mcp/viewport/${study}`;
  const result: VisibleStudy = { study, method: '', pattern: null, levels: [], groupId, drawings: [] };
  if (study === 'resistance') {
    result.method = 'Cluster confirmed pivots; retain tested resistance above the last visible close.';
    result.levels = findLevels(candles, { withDetail: true }).detail.resistance.filter(level => level.touches > 0);
    result.drawings = result.levels.map(level => ({
      action: 'addDrawing', drawingType: 'horizontalLine', groupId, label: 'Resistance',
      points: [{ timestamp: level.last_touch_ts, price: level.price }],
    }));
  } else if (study === 'fibonacci') {
    result.method = 'Fibonacci retracement between the last two confirmed, alternating ATR-filtered swing pivots.';
    const pivots = buildScanContext(candles).zigzag.slice(-2);
    if (pivots.length === 2 && pivots[0].price !== pivots[1].price && pivots[0].ts < pivots[1].ts) {
      result.drawings.push({
        action: 'addDrawing', drawingType: 'fibRetracement', groupId, label: 'Visible swing retracement',
        points: [pivots[1], pivots[0]].map(pivot => ({ timestamp: pivot.ts, price: pivot.price })),
      });
    }
  } else {
    result.method = 'Highest-scoring qualifying pattern with a structural anchor in the last quarter of the visible time window. Confidence is a heuristic score.';
    if (candles.length > 0) {
      const recent = selectRecentPatterns(detectPatterns(candles), candles[0].timestamp, candles.at(-1)!.timestamp);
      const matches = recent.filter(hit => study === 'channel' ? hit.kind.startsWith('channel_') : hit.kind === study);
      result.pattern = matches.sort((a, b) => b.confidence - a.confidence)[0] ?? null;
      if (result.pattern) result.drawings = mapPatternToDrawings(result.pattern, 1, groupId);
      else if (study === 'channel') fitChannelEnvelope(candles, result);
    }
  }
  return result;
}
