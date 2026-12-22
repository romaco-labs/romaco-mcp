import { describe, expect, it, vi } from 'vitest';
import {
  BridgeChartAdapter,
  ChartActionRejectedError,
} from '../../../src/adapters/outbound/chart/BridgeChartAdapter.js';
import type { BridgeTransport } from '../../../src/adapters/outbound/chart/BridgeChartAdapter.js';
import { ChartMutationPreflightError } from '../../../src/application/ports/chart.js';
import { createChartId } from '../../../src/domain/chart/model.js';
import { createDatasetId } from '../../../src/domain/dataset/model.js';

const EXPECTED_IDENTITY = {
  chartId: createChartId('primary'),
  symbol: 'AAPL',
  timeframe: '1h' as const,
  datasetId: createDatasetId('dataset-a'),
};

function transport(overrides: Partial<BridgeTransport> = {}): BridgeTransport {
  return {
    isConnected: true,
    chartId: 'primary',
    binding: {
      chartId: 'primary',
      symbol: 'AAPL',
      resolution: '1h',
      datasetId: 'dataset-a',
      capabilities: { chartStateVersion: 2 },
    },
    getContext: vi.fn(async () => ({
      identity: {
        chartId: 'primary',
        symbol: 'aapl',
        resolution: '1h',
        datasetId: 'dataset-a',
      },
      capabilities: { chartStateVersion: 2 },
    })),
    executeAction: vi.fn(async () => ({ success: true })),
    captureSnapshot: vi.fn(async () => 'data:image/png;base64,x'),
    ...overrides,
  } as BridgeTransport;
}

describe('BridgeChartAdapter', () => {
  it('maps nested chartId, symbol, resolution, and dataset into canonical identity', async () => {
    const adapter = new BridgeChartAdapter(transport());

    await expect(adapter.getIdentity()).resolves.toEqual({
      chartId: 'primary',
      symbol: 'AAPL',
      timeframe: '1h',
      datasetId: 'dataset-a',
    });
  });

  it('throws typed rejection when ActionResult.success is false', async () => {
    const result = {
      success: false,
      error: 'host denied',
      data: { code: 'ACTION_POLICY_DENIED', risk: 'destructive' },
    };
    const adapter = new BridgeChartAdapter(transport({
      executeAction: vi.fn(async () => result),
    }));

    const error = await adapter.execute(
      { action: 'zoomIn' },
      { expectedIdentity: EXPECTED_IDENTITY },
    ).catch((reason) => reason);

    expect(error).toBeInstanceOf(ChartActionRejectedError);
    expect((error as ChartActionRejectedError).result).toEqual(result);
  });

  it('extracts resource ids from successful actions', async () => {
    const adapter = new BridgeChartAdapter(transport({
      executeAction: vi.fn(async () => ({
        success: true,
        data: { indicatorId: 'indicator-1' },
      })),
    }));

    await expect(adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI', params: [14] },
      { expectedIdentity: EXPECTED_IDENTITY },
    )).resolves.toMatchObject({ resourceIds: ['indicator-1'] });
  });

  it('sends one atomic replacement action after identity validation', async () => {
    const fake = transport();
    const adapter = new BridgeChartAdapter(fake);

    await adapter.replaceDrawingGroup({
      groupId: 'romaco-mcp/thesis',
      idempotencyKey: 'analysis_1:primary',
      expectedIdentity: EXPECTED_IDENTITY,
      drawings: [{
        action: 'addDrawing',
        drawingType: 'horizontalLine',
        points: [{ timestamp: 1_000, price: 100 }],
        groupId: 'ignored-by-adapter',
      }],
    });

    expect(fake.executeAction).toHaveBeenCalledOnce();
    expect(fake.executeAction).toHaveBeenCalledWith({
      action: 'replaceAgentDrawingGroup',
      groupId: 'romaco-mcp/thesis',
      idempotencyKey: 'analysis_1:primary',
      expectedIdentity: {
        chartId: 'primary', symbol: 'AAPL', resolution: '1h', datasetId: 'dataset-a',
      },
      drawings: [{
        drawingType: 'horizontalLine',
        points: [{ timestamp: 1_000, price: 100 }],
        label: undefined,
        style: undefined,
        paneId: undefined,
      }],
    });
  });

  it('fails closed before mutation when chart identity differs', async () => {
    const fake = transport();
    const adapter = new BridgeChartAdapter(fake);

    const error = await adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI' },
      { expectedIdentity: { ...EXPECTED_IDENTITY, symbol: 'MSFT' } },
    ).catch((cause) => cause);
    expect(error).toBeInstanceOf(ChartMutationPreflightError);
    expect(error).toHaveProperty('message', expect.stringMatching(/symbol mismatch/i));
    expect(fake.executeAction).not.toHaveBeenCalled();
  });

  it('carries expected identity inside ordinary outbound actions for host-side revalidation', async () => {
    const fake = transport();
    const adapter = new BridgeChartAdapter(fake);
    const expectedIdentity = EXPECTED_IDENTITY;

    await adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI', params: [14] },
      { expectedIdentity },
    );

    expect(fake.executeAction).toHaveBeenCalledWith({
      action: 'addIndicator',
      indicatorType: 'RSI',
      params: [14],
      expectedIdentity: {
        chartId: 'primary', symbol: 'AAPL', resolution: '1h', datasetId: 'dataset-a',
      },
    });
  });

  it.each([
    ['chartId', { ...EXPECTED_IDENTITY, chartId: createChartId('secondary') }, /identity mismatch/i],
    ['symbol', { ...EXPECTED_IDENTITY, symbol: 'MSFT' }, /symbol mismatch/i],
    ['resolution', { ...EXPECTED_IDENTITY, timeframe: '4h' as const }, /timeframe mismatch/i],
    ['dataset', { ...EXPECTED_IDENTITY, datasetId: createDatasetId('dataset-b') }, /dataset mismatch/i],
  ])('rejects cross-%s writes before mutation', async (_field, expectedIdentity, message) => {
    const fake = transport();
    const adapter = new BridgeChartAdapter(fake);

    await expect(adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI' },
      { expectedIdentity },
    )).rejects.toThrow(message);
    expect(fake.executeAction).not.toHaveBeenCalled();
  });

  it('rejects old hosts without chart state v2 capability before mutation', async () => {
    const fake = transport({
      getContext: vi.fn(async () => ({
        identity: {
          chartId: 'primary', symbol: 'AAPL', resolution: '1h', datasetId: 'dataset-a',
        },
      })),
    });
    const adapter = new BridgeChartAdapter(fake);

    const error = await adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI' },
      { expectedIdentity: EXPECTED_IDENTITY },
    ).catch((cause) => cause);
    expect(error).toBeInstanceOf(ChartMutationPreflightError);
    expect(error).toHaveProperty('message', expect.stringMatching(/chartStateVersion:2/i));
    expect(fake.executeAction).not.toHaveBeenCalled();
  });

  it('rejects hosts missing dataset identity before mutation', async () => {
    const fake = transport({
      getContext: vi.fn(async () => ({
        identity: { chartId: 'primary', symbol: 'AAPL', resolution: '1h' },
        capabilities: { chartStateVersion: 2 },
      })),
    });
    const adapter = new BridgeChartAdapter(fake);

    await expect(adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI' },
      { expectedIdentity: EXPECTED_IDENTITY },
    )).rejects.toThrow(/datasetId/i);
    expect(fake.executeAction).not.toHaveBeenCalled();
  });

  it('rejects nested context identity whose chartId differs from paired ready chartId', async () => {
    const fake = transport({
      getContext: vi.fn(async () => ({
        identity: {
          chartId: 'secondary', symbol: 'AAPL', resolution: '1h', datasetId: 'dataset-a',
        },
        capabilities: { chartStateVersion: 2 },
      })),
    });
    const adapter = new BridgeChartAdapter(fake);

    await expect(adapter.getIdentity()).rejects.toThrow(/context identity mismatch/i);
  });

  it('rejects fresh context identity that drifted from paired ready binding', async () => {
    const fake = transport({
      getContext: vi.fn(async () => ({
        identity: {
          chartId: 'primary', symbol: 'AAPL', resolution: '1h', datasetId: 'dataset-b',
        },
        capabilities: { chartStateVersion: 2 },
      })),
    });
    const adapter = new BridgeChartAdapter(fake);

    await expect(adapter.execute(
      { action: 'addIndicator', indicatorType: 'RSI' },
      { expectedIdentity: EXPECTED_IDENTITY },
    )).rejects.toThrow(/dataset mismatch/i);
    expect(fake.executeAction).not.toHaveBeenCalled();
  });

  it('does not expose claimed state v2 capability from legacy transport', async () => {
    const adapter = new BridgeChartAdapter(transport({ binding: null }));

    await expect(adapter.getCapabilities()).resolves.toBeNull();
    await expect(adapter.getContext({ includeCandles: false })).resolves.toMatchObject({
      capabilities: undefined,
    });
  });

  it('rejects malformed visible candle arrays at the adapter boundary', async () => {
    const adapter = new BridgeChartAdapter(transport({
      binding: null,
      getContext: vi.fn(async () => ({
        symbol: 'AAPL',
        resolution: '1h',
        visibleCandles: [{
          timestamp: 1_000,
          open: 100,
          high: 101,
          low: 99,
          close: 100,
          volume: Number.NaN,
        }],
      })),
    }));

    await expect(adapter.getContext({ includeCandles: true })).rejects.toThrow(/chart candle/i);
  });

  it('normalizes omitted chart volume to zero while retaining numeric validation', async () => {
    const adapter = new BridgeChartAdapter(transport({
      binding: null,
      getContext: vi.fn(async () => ({
        symbol: 'AAPL',
        resolution: '1h',
        visibleCandles: [{
          timestamp: 1_000,
          open: 100,
          high: 101,
          low: 99,
          close: 100,
        }],
      })),
    }));

    await expect(adapter.getContext({ includeCandles: true })).resolves.toMatchObject({
      visibleCandles: [{ volume: 0 }],
    });
  });

  it('omits malformed optional overlay observations without breaking concise context reads', async () => {
    const adapter = new BridgeChartAdapter(transport({
      binding: null,
      getContext: vi.fn(async () => ({
        symbol: 'AAPL',
        resolution: '1h',
        totalCandles: 300,
        existingIndicators: [{ id: 'rsi-14', name: 'RSI', params: [14] }, {}],
        existingDrawings: [{ id: 'partial', type: 'trendline', points: [{}, {}] }],
        alerts: [{}, { id: 'alert-1', price: 100, direction: 'above' }],
      })),
    }));

    await expect(adapter.getContext({ includeCandles: false })).resolves.toMatchObject({
      indicators: [{ id: 'rsi-14', type: 'RSI', params: [14] }],
      drawings: [],
      alerts: [{ id: 'alert-1', price: 100, direction: 'above' }],
    });
  });
});
