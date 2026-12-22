import { describe, expect, it, vi } from 'vitest';
import { OpenPaperPositionUseCase } from '../../src/application/use-cases/openPaperPosition.js';
import { InMemoryPaperPositionIdempotencyStore } from '../../src/adapters/outbound/persistence/InMemoryPaperPositionIdempotencyStore.js';
import type { ChartPort } from '../../src/application/ports/chart.js';
import { ChartMutationPreflightError } from '../../src/application/ports/chart.js';
import { createChartId } from '../../src/domain/chart/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';

const identity = {
  chartId: createChartId('primary'), symbol: 'AAPL', timeframe: '1d' as const,
  datasetId: createDatasetId('dataset-aapl'),
};

function fixture() {
  const chart: ChartPort = {
    isConnected: () => true,
    getCapabilities: vi.fn(async () => ({ chartStateVersion: 2 as const })),
    getIdentity: vi.fn(async () => identity),
    getContext: vi.fn(),
    execute: vi.fn(async () => ({ success: true, data: { positionId: 'host-paper-1' } })),
    replaceDrawingGroup: vi.fn(),
    captureSnapshot: vi.fn(),
  };
  return {
    chart,
    useCase: new OpenPaperPositionUseCase(chart, new InMemoryPaperPositionIdempotencyStore()),
  };
}

describe('OpenPaperPositionUseCase', () => {
  it.each([
    { side: 'long' as const, quantity: 0, idempotencyKey: 'invalid-zero' },
    { side: 'long' as const, quantity: Number.NaN, idempotencyKey: 'invalid-nan' },
    { side: 'short' as const, quantity: 1, stopLoss: -1, idempotencyKey: 'invalid-stop' },
    { side: 'short' as const, quantity: 1, takeProfit: Number.POSITIVE_INFINITY, idempotencyKey: 'invalid-target' },
  ])('enforces numeric invariants outside MCP adapter: $idempotencyKey', async (input) => {
    const context = fixture();
    await expect(context.useCase.prepare(input)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(context.chart.execute).not.toHaveBeenCalled();
  });

  it('opens only a paper action with exact identity after preparation', async () => {
    const context = fixture();
    const prepared = await context.useCase.prepare({
      side: 'long', quantity: 10, stopLoss: 145, takeProfit: 160, idempotencyKey: 'paper-aapl-1',
    });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('fixture unexpectedly replayed');

    const result = await context.useCase.execute(prepared);

    expect(context.chart.execute).toHaveBeenCalledWith(
      { action: 'openPaperLong', quantity: 10, stopLoss: 145, takeProfit: 160 },
      { expectedIdentity: identity, idempotencyKey: 'paper-aapl-1' },
    );
    expect(result).toEqual({
      replayed: false,
      receipt: {
        mode: 'paper',
        side: 'long',
        quantity: 10,
        stopLoss: 145,
        takeProfit: 160,
        chartIdentity: identity,
        idempotencyKey: 'paper-aapl-1',
        hostPositionId: 'host-paper-1',
      },
    });
  });

  it('rejects an old host before approval state or chart write', async () => {
    const context = fixture();
    context.chart.getCapabilities = vi.fn(async () => null);

    await expect(context.useCase.prepare({
      side: 'long', quantity: 1, idempotencyKey: 'paper-old-host',
    })).rejects.toMatchObject({ code: 'CHART_NOT_READY' });

    expect(context.chart.getIdentity).not.toHaveBeenCalled();
    expect(context.chart.execute).not.toHaveBeenCalled();
  });

  it('releases idempotency after safe pre-dispatch rejection', async () => {
    const context = fixture();
    vi.mocked(context.chart.execute).mockRejectedValueOnce(
      new ChartMutationPreflightError('paired binding changed'),
    );
    const input = { side: 'long' as const, quantity: 1, idempotencyKey: 'paper-preflight' };
    const prepared = await context.useCase.prepare(input);
    if (prepared.kind !== 'ready') throw new Error('fixture unexpectedly replayed');

    await expect(context.useCase.execute(prepared)).rejects.toMatchObject({
      code: 'CHART_NOT_READY', retryable: true,
    });
    await expect(context.useCase.prepare(input)).resolves.toMatchObject({ kind: 'ready' });
  });

  it('replays same key/payload receipt without another chart write', async () => {
    const context = fixture();
    const input = { side: 'short' as const, quantity: 3, idempotencyKey: 'paper-aapl-replay' };
    const first = await context.useCase.prepare(input);
    if (first.kind !== 'ready') throw new Error('fixture unexpectedly replayed');
    const applied = await context.useCase.execute(first);

    const replay = await context.useCase.prepare(input);
    expect(replay).toEqual({ kind: 'replay', receipt: applied.receipt });
    expect(context.chart.execute).toHaveBeenCalledTimes(1);
  });

  it('denies same key with different payload before chart write', async () => {
    const context = fixture();
    const first = await context.useCase.prepare({
      side: 'long', quantity: 1, idempotencyKey: 'paper-conflict',
    });
    if (first.kind !== 'ready') throw new Error('fixture unexpectedly replayed');
    await context.useCase.execute(first);

    await expect(context.useCase.prepare({
      side: 'long', quantity: 2, idempotencyKey: 'paper-conflict',
    })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(context.chart.execute).toHaveBeenCalledTimes(1);
  });

  it('makes host-rejected outcome terminal until manual reconciliation', async () => {
    const context = fixture();
    vi.mocked(context.chart.execute).mockRejectedValueOnce(new Error('denied'));
    const input = { side: 'long' as const, quantity: 1, idempotencyKey: 'paper-retry' };
    const first = await context.useCase.prepare(input);
    if (first.kind !== 'ready') throw new Error('fixture unexpectedly replayed');
    await expect(context.useCase.execute(first)).rejects.toMatchObject({
      code: 'ACTION_DENIED',
      message: 'Chart rejected approved paper position: denied',
    });

    await expect(context.useCase.prepare(input)).rejects.toMatchObject({
      code: 'ACTION_DENIED',
      retryable: false,
      message: expect.stringMatching(/indeterminate/i),
    });
    await expect(context.useCase.prepare({
      ...input,
      quantity: 2,
    })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
});
