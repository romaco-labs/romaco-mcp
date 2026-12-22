import { simpleReturns } from './research.js';
import type { Candle } from './types.js';

export function alignCandles(left: readonly Candle[], right: readonly Candle[], bars: number) {
  const rightIndex = new Map(right.map(candle => [candle.timestamp, candle.close]));
  return left.flatMap(candle => {
    const reference = rightIndex.get(candle.timestamp);
    return reference === undefined ? [] : [{ timestamp: candle.timestamp, left: candle.close, right: reference }];
  }).slice(-bars);
}

export function pearson(left: readonly number[], right: readonly number[]): number | null {
  if (left.length !== right.length || left.length < 2) return null;
  const average = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const a = average(left);
  const b = average(right);
  let covariance = 0;
  let leftSquares = 0;
  let rightSquares = 0;
  for (let i = 0; i < left.length; i++) {
    const x = left[i] - a;
    const y = right[i] - b;
    covariance += x * y;
    leftSquares += x ** 2;
    rightSquares += y ** 2;
  }
  if (leftSquares === 0 || rightSquares === 0) return null;
  return Math.max(-1, Math.min(1, covariance / Math.sqrt(leftSquares * rightSquares)));
}

/** Search earlier, non-overlapping windows using correlation of return shape. */
export function matchHistoricalReturns(candles: readonly Candle[], window: number, horizon: number, limit: number) {
  const closes = candles.map(bar => bar.close);
  const returns = simpleReturns(closes);
  const recentStart = returns.length - window;
  const target = returns.slice(recentStart);
  const results: { start: number; end: number; correlation: number; forwardReturn: number; outcomeBar: number; endIndex: number }[] = [];
  for (let start = 0; start + window + horizon <= recentStart; start++) {
    const end = start + window;
    const correlation = pearson(target, returns.slice(start, end));
    if (correlation === null) continue;
    results.push({
      start: candles[start].timestamp,
      end: candles[end].timestamp,
      correlation,
      forwardReturn: closes[end + horizon] / closes[end] - 1,
      outcomeBar: candles[end + horizon].timestamp,
      endIndex: end,
    });
  }
  results.sort((a, b) => b.correlation - a.correlation || a.start - b.start);
  const distinct: typeof results = [];
  for (const result of results) {
    if (distinct.every(existing => Math.abs(existing.endIndex - result.endIndex) >= window + horizon)) {
      distinct.push(result);
      if (distinct.length === limit) break;
    }
  }
  return distinct.map(({ endIndex: _endIndex, ...match }) => match);
}

/** Input event times are UTC Unix seconds. Post-window data must be fully available. */
export function studyEvents(
  candles: readonly Candle[],
  events: readonly { timestamp: number; label: string }[],
  preBars: number,
  postBars: number,
) {
  return events.map(event => {
    const firstPost = candles.findIndex(bar => bar.timestamp >= event.timestamp);
    if (firstPost < preBars + 1 || firstPost + postBars > candles.length) {
      return { ...event, status: 'insufficient-data' as const, preReturn: null, postReturn: null, alignedBar: null };
    }
    const before = candles[firstPost - preBars - 1].close;
    const prior = candles[firstPost - 1].close;
    const end = candles[firstPost + postBars - 1].close;
    return {
      ...event,
      status: 'ok' as const,
      alignedBar: candles[firstPost].timestamp,
      preReturn: prior / before - 1,
      postReturn: end / prior - 1,
    };
  });
}
