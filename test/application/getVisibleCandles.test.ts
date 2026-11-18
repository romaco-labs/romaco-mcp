import { describe, expect, it, vi } from 'vitest';
import type { ChartPort } from '../../src/application/ports/chart.js';
import { GetVisibleCandlesUseCase } from '../../src/application/use-cases/getVisibleCandles.js';
import { createChartId } from '../../src/domain/chart/model.js';

const candles = [
  { timestamp: 1, open: 10, high: 12, low: 9, close: 11, volume: 100 },
  { timestamp: 2, open: 11, high: 14, low: 10, close: 13, volume: 200 },
];

function chart(overrides: Partial<ChartPort> = {}): ChartPort {
  return {
    isConnected: () => true,
    getIdentity: vi.fn(),
    getContext: vi.fn(async () => ({
      identity: { chartId: createChartId('chart_aapl'), symbol: 'AAPL' },
      visibleCandles: candles,
    })),
    execute: vi.fn(),
    replaceDrawingGroup: vi.fn(),
    captureSnapshot: vi.fn(),
    ...overrides,
  };
}

describe('GetVisibleCandlesUseCase', () => {
  it('reads one validated snapshot and computes concise metrics', async () => {
    const live = chart();
    const result = await new GetVisibleCandlesUseCase(live).execute();

    expect(live.getContext).toHaveBeenCalledWith({ includeCandles: true });
    expect(result.identity).toEqual({ chartId: 'chart_aapl', symbol: 'AAPL' });
    expect(result.summary).toMatchObject({
      count: 2,
      first_ts: 1,
      last_ts: 2,
      ohlc_range: { minLow: 9, maxHigh: 14, openFirst: 10, closeLast: 13 },
      volume: { sum: 300, avg: 150, max: 200 },
    });
  });

  it('returns clones rather than host-owned candle references', async () => {
    const result = await new GetVisibleCandlesUseCase(chart()).execute();

    expect(result.candles).not.toBe(candles);
    expect(result.candles[0]).not.toBe(candles[0]);
  });

  it('maps disconnected chart reads to stable recovery error', async () => {
    const live = chart({ getContext: vi.fn(async () => { throw new Error('No chart connected'); }) });

    await expect(new GetVisibleCandlesUseCase(live).execute()).rejects.toMatchObject({
      code: 'CHART_NOT_CONNECTED',
      retryable: true,
    });
  });
});
