import { describe, expect, it, vi } from 'vitest';
import type { ChartPort } from '../../src/application/ports/chart.js';
import { ChartViewUseCase } from '../../src/application/use-cases/chartView.js';
import { createChartId } from '../../src/domain/chart/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';

const identity = {
  chartId: createChartId('chart_aapl'),
  symbol: 'AAPL',
  timeframe: '1d' as const,
  datasetId: createDatasetId('dataset_aapl'),
};

function chart(overrides: Partial<ChartPort> = {}): ChartPort {
  return {
    isConnected: () => true,
    getIdentity: vi.fn(async () => identity),
    getContext: vi.fn(),
    execute: vi.fn(async () => ({ success: true, data: { zoomLevel: 2 } })),
    replaceDrawingGroup: vi.fn(),
    captureSnapshot: vi.fn(),
    ...overrides,
  };
}

describe('ChartViewUseCase', () => {
  it('zooms with exact identity and reports host zoom level', async () => {
    const live = chart();
    const result = await new ChartViewUseCase(live).zoom({ direction: 'in', factor: 2 });

    expect(result).toEqual({ identity, direction: 'in', factor: 2, zoomLevel: 2 });
    expect(live.execute).toHaveBeenCalledWith(
      { action: 'zoomIn', factor: 2 },
      { expectedIdentity: identity },
    );
  });

  it('uses host default factor without adding an undefined command field', async () => {
    const live = chart();
    const result = await new ChartViewUseCase(live).zoom({ direction: 'out' });

    expect(result.factor).toBe(1.5);
    expect(live.execute).toHaveBeenCalledWith(
      { action: 'zoomOut' },
      { expectedIdentity: identity },
    );
  });

  it('resets view with exact identity', async () => {
    const live = chart();
    const result = await new ChartViewUseCase(live).reset();

    expect(result).toEqual({ identity, reset: true, zoomLevel: 2 });
    expect(live.execute).toHaveBeenCalledWith(
      { action: 'resetView' },
      { expectedIdentity: identity },
    );
  });

  it('rejects incomplete identity before chart mutation', async () => {
    const live = chart({
      getIdentity: vi.fn(async () => ({ chartId: createChartId('chart_aapl') })),
    });

    await expect(new ChartViewUseCase(live).zoom({ direction: 'in' })).rejects.toMatchObject({
      code: 'CHART_NOT_READY',
    });
    expect(live.execute).not.toHaveBeenCalled();
  });

  it('rejects invalid factors before chart access', async () => {
    const live = chart();

    await expect(new ChartViewUseCase(live).zoom({ direction: 'in', factor: Number.NaN }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(live.getIdentity).not.toHaveBeenCalled();
    expect(live.execute).not.toHaveBeenCalled();
  });

  it('maps explicit host rejection without claiming success', async () => {
    const live = chart({ execute: vi.fn(async () => ({ success: false, error: 'host policy denied' })) });

    await expect(new ChartViewUseCase(live).reset()).rejects.toMatchObject({
      code: 'ACTION_DENIED',
      message: 'host policy denied',
    });
  });

  it('moves replay cursor with exact identity and reports actual timestamp', async () => {
    const live = chart({
      execute: vi.fn(async () => ({
        success: true,
        data: { mode: 'replay', barIndex: 8, actualTimestamp: 1_700_000_001_000 },
      })),
    });
    const result = await new ChartViewUseCase(live).goToTimestamp(1_700_000_000_000);

    expect(result).toMatchObject({
      identity,
      targetTimestamp: 1_700_000_000_000,
      actualTimestamp: 1_700_000_001_000,
      mode: 'replay',
    });
    expect(live.execute).toHaveBeenCalledWith(
      { action: 'goToTimestamp', timestamp: 1_700_000_000_000 },
      { expectedIdentity: identity },
    );
  });

  it('reports viewport mode and unknown actual timestamp when host omits data', async () => {
    const live = chart({ execute: vi.fn(async () => ({ success: true })) });
    const result = await new ChartViewUseCase(live).goToTimestamp(1_700_000_000_000);

    expect(result).toMatchObject({ mode: 'viewport', actualTimestamp: null });
  });

  it('rejects non-finite timestamp before chart access', async () => {
    const live = chart();

    await expect(new ChartViewUseCase(live).goToTimestamp(Number.POSITIVE_INFINITY))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(live.getIdentity).not.toHaveBeenCalled();
    expect(live.execute).not.toHaveBeenCalled();
  });
});
