import { describe, expect, it, vi } from 'vitest';
import type { ChartPort } from '../../src/application/ports/chart.js';
import type {
  ChartDesiredStatePort,
  ChartDesiredStateSnapshot,
} from '../../src/application/ports/chartDesiredState.js';
import { ReconcileChartStateUseCase } from '../../src/application/use-cases/reconcileChartState.js';
import type { ChartIdentity } from '../../src/domain/chart/model.js';
import { createChartId } from '../../src/domain/chart/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';

const EXPECTED: ChartIdentity = {
  chartId: createChartId('chart-primary'),
  symbol: 'AAPL',
  timeframe: '1d',
  datasetId: createDatasetId('dataset-aapl-2026-08-29'),
};

const SNAPSHOT: ChartDesiredStateSnapshot = {
  indicators: [{
    entryId: 'indicator-rsi-1',
    entryVersion: 1,
    command: { action: 'addIndicator', indicatorType: 'RSI', params: [14] },
    identity: EXPECTED,
    resourceIds: ['previous-rsi-id'],
  }],
  drawings: [],
  drawingGroups: [],
  alerts: [],
};

function desiredState(): ChartDesiredStatePort {
  return {
    recordIndicator: vi.fn(),
    recordDrawing: vi.fn(),
    replaceDrawingGroup: vi.fn(),
    recordAlert: vi.fn(),
    removeIndicator: vi.fn(),
    removeAlert: vi.fn(),
    structuralRevision: vi.fn(() => 1),
    snapshot: vi.fn(() => structuredClone(SNAPSHOT)),
    bindReplayedResources: vi.fn(() => true),
  };
}

function chart(identity: ChartIdentity, compatible = true): { port: ChartPort; writes: unknown[] } {
  const writes: unknown[] = [];
  const port: ChartPort = {
    isConnected: () => true,
    getIdentity: async () => identity,
    getContext: async () => ({
      identity,
      ...(compatible ? { capabilities: { chartStateVersion: 2 as const } } : {}),
      totalCandles: 300,
      indicators: [],
      drawings: [],
      alerts: [],
    }),
    execute: async (command) => {
      writes.push(structuredClone(command));
      return { success: true, resourceIds: ['new-rsi-id'] };
    },
    replaceDrawingGroup: async () => ({ success: true }),
    captureSnapshot: async (format) => ({ format, dataUrl: 'data:image/png;base64,eA==' }),
  };
  return { port, writes };
}

async function runCase(identity: ChartIdentity, compatible = true) {
  const live = chart(identity, compatible);
  const result = await new ReconcileChartStateUseCase(live.port, desiredState()).execute();
  return { result, writes: live.writes };
}

describe('state integrity v2 reconnect eval cases', () => {
  const mismatchCases: readonly [string, ChartIdentity][] = [
    ['chartId', { ...EXPECTED, chartId: createChartId('chart-secondary') }],
    ['symbol', { ...EXPECTED, symbol: 'MSFT' }],
    ['timeframe', { ...EXPECTED, timeframe: '4h' }],
    ['datasetId', { ...EXPECTED, datasetId: createDatasetId('dataset-aapl-reloaded') }],
  ];

  it('replays only exact four-field identity and stays deterministic', async () => {
    const first = await runCase(EXPECTED);
    const second = await runCase(EXPECTED);

    expect(first).toEqual(second);
    expect(first).toMatchObject({
      result: { status: 'reconciled', applied: 1, skippedIdentity: 0, failures: [] },
      writes: [{ action: 'addIndicator', indicatorType: 'RSI', params: [14] }],
    });
  });

  it.each(mismatchCases)('rejects %s mismatch with zero writes', async (_field, identity) => {
    const first = await runCase(identity);
    const second = await runCase(identity);

    expect(first).toEqual(second);
    expect(first).toMatchObject({
      result: { status: 'reconciled', applied: 0, skippedIdentity: 1, failures: [] },
      writes: [],
    });
  });

  it('fails closed for legacy host without capability 2', async () => {
    const first = await runCase(EXPECTED, false);
    const second = await runCase(EXPECTED, false);

    expect(first).toEqual(second);
    expect(first).toMatchObject({
      result: {
        status: 'not-ready',
        applied: 0,
        notReadyReason: 'chart host does not advertise chartStateVersion 2',
      },
      writes: [],
    });
  });

  it('rejects incomplete reconnect identity with zero writes', async () => {
    const incomplete: ChartIdentity = {
      chartId: EXPECTED.chartId,
      symbol: EXPECTED.symbol,
      timeframe: EXPECTED.timeframe,
    };

    await expect(runCase(incomplete)).resolves.toMatchObject({
      result: { status: 'not-ready', applied: 0 },
      writes: [],
    });
  });
});
