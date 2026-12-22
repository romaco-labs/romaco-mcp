import { describe, expect, it } from 'vitest';
import { computeVisibleStudy, VIEWPORT_STUDIES } from '../../src/application/visibleStudy.js';
import { prepareVisibleStudy } from '../../src/application/use-cases/visibleChartStudy.js';
import { createChartId } from '../../src/domain/chart/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';
import { compressVisibleCandles } from '../../src/compression/snapshot.js';
import { channelUpCandles, cupHandleCandles, headShouldersCandles, vBottomCandles } from '../compression/fixtures.js';

describe('deterministic visible viewport studies', () => {
  it('uses detector anchors for explicit pattern families', () => {
    const cup = computeVisibleStudy('cup_handle', cupHandleCandles());
    expect(cup.pattern?.kind).toBe('cup_handle');
    expect(cup.drawings.map(d => d.drawingType)).toContain('brush');
    expect(computeVisibleStudy('cup_handle', vBottomCandles()).drawings).toEqual([]);
    expect(computeVisibleStudy('head_shoulders', headShouldersCandles()).pattern?.kind).toBe('head_shoulders');
    expect(computeVisibleStudy('channel', channelUpCandles()).drawings.some(d => d.drawingType === 'parallelChannel')).toBe(true);
  });

  it('reports structural observations and suppresses fitted prices and price targets', () => {
    const bars = cupHandleCandles();
    const result = computeVisibleStudy('cup_handle', bars);
    expect(result.asOf).toBe(bars.at(-1)!.timestamp);
    expect(result.pattern?.target_price).toBeUndefined();
    for (const point of result.drawings.flatMap(d => d.points)) {
      const bar = bars.find(b => b.timestamp === point.timestamp)!;
      expect([bar.high, bar.low, bar.close]).toContain(point.price);
    }
    const observations = bars.map(b => ({ ...b, high: b.close, low: b.close, open: b.close }));
    expect(computeVisibleStudy('head_shoulders', observations).pattern).toBeNull();
  });

  it('uses reverse-chronological SDK anchors for retracement from a confirmed swing', () => {
    const [fib] = computeVisibleStudy('fibonacci', channelUpCandles()).drawings;
    expect(fib.drawingType).toBe('fibRetracement');
    expect(fib.points[0].timestamp).toBeGreaterThan(fib.points[1].timestamp);
  });

  it('requires tested clusters for resistance, and draws nothing on empty input', () => {
    const candles = headShouldersCandles();
    const result = computeVisibleStudy('resistance', candles);
    expect(result.levels.length).toBeGreaterThan(0);
    for (const level of result.levels) {
      expect(level.price).toBeGreaterThan(candles.at(-1)!.close);
      expect(level.touches).toBeGreaterThan(0);
    }
    for (const study of VIEWPORT_STUDIES) expect(computeVisibleStudy(study, []).drawings).toEqual([]);
  });

  it('binds the proposal to all visible OHLCV and exact chart identity, including middle-bar edits', async () => {
    const candles = cupHandleCandles();
    const identity = { chartId: createChartId('chart1'), symbol: 'AAPL', timeframe: '1h' as const, datasetId: createDatasetId('dataset1') };
    const input = { candles, identity, summary: compressVisibleCandles(candles) };
    const first = await prepareVisibleStudy(input, 'cup_handle');
    expect(first.proposalId).toMatch(/^[0-9a-f]{64}$/);
    expect((await prepareVisibleStudy(input, 'cup_handle')).proposalId).toBe(first.proposalId);
    expect((await prepareVisibleStudy({ ...input, identity: { ...identity, symbol: 'MSFT' } }, 'cup_handle')).proposalId).not.toBe(first.proposalId);
    const changed = candles.map((c, i) => i === 9 ? { ...c, volume: c.volume + 1 } : c);
    expect((await prepareVisibleStudy({ ...input, candles: changed }, 'cup_handle')).proposalId).not.toBe(first.proposalId);
    expect((await prepareVisibleStudy({ ...input, identity: { chartId: identity.chartId } }, 'cup_handle')).proposalId).toBeNull();
    await expect(prepareVisibleStudy({ ...input, candles: [...candles].reverse() }, 'cup_handle')).rejects.toMatchObject({ code: 'CHART_NOT_READY' });
  });
});

it('fits a descriptive channel by bar index across closed sessions when the pattern detector abstains', () => {
  const closes = [100, 106, 101, 109, 102, 108];
  const days = [1, 2, 3, 6, 7, 8];
  const candles = closes.map((close, i) => ({
    timestamp: Date.UTC(2026, 6, days[i]), open: close, high: close + 1, low: close - 2, close, volume: 100,
  }));
  const result = computeVisibleStudy('channel', candles);
  expect(result.pattern).toBeNull();
  expect(result.method).toContain('No recent qualifying channel pattern');
  expect(result.regression?.coordinate).toBe('bar-index');
  expect(result.regression?.r2).toBeGreaterThanOrEqual(0);
  const [start, end, upper] = result.drawings[0].points;
  expect(result.drawings[0].drawingType).toBe('parallelChannel');
  expect(start.timestamp).toBe(candles[0].timestamp);
  expect(end.timestamp).toBe(candles.at(-1)!.timestamp);
  const slope = (end.price - start.price) / (candles.length - 1);
  expect(result.regression?.slopePerBar).toBeCloseTo(slope);
  for (const [i, candle] of candles.entries()) {
    const bottom = start.price + slope * i;
    expect(candle.low + 1e-8).toBeGreaterThanOrEqual(bottom);
    expect(candle.high - 1e-8).toBeLessThanOrEqual(bottom + upper.price - end.price);
  }
  const flat = candles.map(c => ({ ...c, open: 100, close: 100, high: 100, low: 100 }));
  expect(computeVisibleStudy('channel', flat).drawings).toEqual([]);
  expect(computeVisibleStudy('channel', candles.slice(0, 3)).drawings).toEqual([]);
});
