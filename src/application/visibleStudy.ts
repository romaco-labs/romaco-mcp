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
  groupId: string;
  drawings: Drawing[];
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
    }
  }
  return result;
}
