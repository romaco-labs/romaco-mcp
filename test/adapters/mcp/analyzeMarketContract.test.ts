import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { session } from '../../../src/session.js';
import { createTestClient } from '../../tools/_client.js';

function candles(count = 120, base = 100) {
  return Array.from({ length: count }, (_, index) => ({
    timestamp: 1_700_000_000 + index * 3_600,
    open: base + index * 0.1,
    high: base + 1 + index * 0.1,
    low: base - 1 + index * 0.1,
    close: base + 0.5 + index * 0.1,
    volume: 1_000 + index,
  }));
}

type Harness = Awaited<ReturnType<typeof createTestClient>>;

function datasetIdFrom(result: Awaited<ReturnType<Harness['callTool']>>): string {
  expect(result.isError).toBe(false);
  const id = (result.raw.structuredContent?.context as { datasetId?: string } | undefined)?.datasetId;
  if (!id) throw new Error('Expected a datasetId in the load receipt');
  return id;
}

describe('romaco_analyze_market contract', () => {
  let harness: Harness;

  beforeEach(async () => {
    session.clear();
    harness = await createTestClient();
  });

  afterEach(async () => {
    session.clear();
    await harness.close();
  });

  it('preserves legacy summary text and returns stable identified structured analysis', async () => {
    const loaded = await harness.callTool('romaco_load_candles', {
      source: 'raw',
      symbol: 'AAPL',
      timeframe: '1h',
      rawCandles: candles(),
    });
    const datasetId = datasetIdFrom(loaded);

    const first = await harness.callTool('romaco_analyze_market');
    const second = await harness.callTool('romaco_analyze_market');
    const structured = first.raw.structuredContent as any;

    expect(first.isError).toBe(false);
    expect(JSON.parse(first.text)).toEqual(structured.data.summary);
    expect(structured).toMatchObject({
      status: 'ok',
      data: {
        analysisId: expect.stringMatching(/^analysis_/),
        datasetId,
        dataset: { symbol: 'AAPL', provenance: { datasetHash: expect.stringMatching(/^sha256:/) } },
        engine: 'local',
        degradedFrom: null,
        summary: { meta: { candle_count: 120 } },
      },
      context: {
        analysisId: expect.stringMatching(/^analysis_/),
        datasetId,
        symbol: 'AAPL',
        timeframe: '1h',
      },
    });
    expect((second.raw.structuredContent as any).data.analysisId)
      .toBe(structured.data.analysisId);
  });

  it('analyzes explicit datasets independently of the active dataset', async () => {
    const load = (symbol: string, base: number, activate = true) =>
      harness.callTool('romaco_load_candles', {
        source: 'raw', symbol, timeframe: '1h', rawCandles: candles(120, base), activate,
      });
    const a = datasetIdFrom(await load('AAPL', 100));
    const b = datasetIdFrom(await load('MSFT', 500));
    const detached = datasetIdFrom(await load('NVDA', 250, false));
    const results = await Promise.all([a, b, detached].map(datasetId =>
      harness.callTool('romaco_analyze_market', { datasetId }),
    ));
    for (const [index, datasetId] of [a, b, detached].entries()) {
      expect(results[index].isError).toBe(false);
      expect(results[index].raw.structuredContent).toMatchObject({ context: { datasetId } });
    }
    expect(results.map(result => JSON.parse(result.text).meta.last_price)).toEqual([112.4, 512.4, 262.4]);
    const current = await harness.callTool('romaco_analyze_market');
    expect(current.raw.structuredContent).toMatchObject({ context: { datasetId: b } });
    const missing = await harness.callTool('romaco_analyze_market', { datasetId: 'not-available' });
    expect(missing.isError).toBe(true);
    expect(missing.raw.structuredContent).toMatchObject({ error: { code: 'DATASET_NOT_FOUND' } });
  });

  it('returns structured recovery when no active dataset exists', async () => {
    const result = await harness.callTool('romaco_analyze_market');

    expect(result.isError).toBe(true);
    expect(result.raw.structuredContent).toMatchObject({
      status: 'error',
      data: null,
      error: {
        code: 'SESSION_NOT_LOADED',
        recovery: { action: 'load_dataset' },
      },
    });
  });

  it('returns optional closed-bar research with provenance and excludes future bars', async () => {
    const confirmed = candles();
    const future = { ...confirmed.at(-1)!, timestamp: Math.floor(Date.now() / 1_000) + 86_400 };
    const id = datasetIdFrom(await harness.callTool('romaco_load_candles', {
      source: 'raw', symbol: 'TEST', timeframe: '1h', rawCandles: [...confirmed, future],
    }));
    const [structure, risk] = await Promise.all(['structure', 'risk'].map(kind =>
      harness.callTool('romaco_analyze_market', { datasetId: id, research: { kind } }),
    ));
    expect(structure.isError).toBe(false);
    expect(structure.raw.structuredContent).toMatchObject({
      data: {
        datasetId: id,
        research: {
          kind: 'structure', status: 'ok', method: 'closed-ohlcv-structure-v1',
          provenance: { barCount: 120, returnUnit: 'fraction' },
          data: { falseBreakouts: [], zeroVolumeBars: 0 },
        },
      },
    });
    expect(risk.isError).toBe(false);
    expect(risk.raw.structuredContent).toMatchObject({
      data: { research: {
        kind: 'risk', method: 'empirical-iid-resampling-v1',
        provenance: { barCount: 120 }, data: { conditionalLoss: { frequency: null } },
      } },
    });
    expect(JSON.parse(risk.text)).not.toHaveProperty('research');
  });

  it('advertises a strict output schema', async () => {
    const tools = await harness.client.listTools();
    expect(tools.tools.find((tool) => tool.name === 'romaco_analyze_market')?.outputSchema)
      .toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('publishes rates in basis points and retains explicit reference provenance', async () => {
    const load = async (symbol: string, rate: number) => datasetIdFrom(await harness.callTool('romaco_load_candles', {
      source: 'raw', symbol, timeframe: '1h', activate: false,
      rawCandles: candles().map(bar => ({ ...bar, open: rate, high: rate, low: rate, close: rate })),
    }));
    const [left, right] = await Promise.all([load('CORPORATE', 5.25), load('GOVERNMENT', 4)]);
    const result = await harness.callTool('romaco_analyze_market', {
      datasetId: left, research: { kind: 'comparison', mode: 'yield-percent', referenceDatasetId: right },
    });
    expect(result.isError).toBe(false);
    expect(result.raw.structuredContent).toMatchObject({ data: { research: {
      method: 'aligned-yield-spread-v1',
      status: 'ok',
      reference: { datasetId: right },
      data: { currentSpreadBps: 125, spreadChangeBps: 0, alignedBars: 120 },
    } } });
  });

  it('runs candidate model evaluation through the public schema', async () => {
    let price = 100;
    const sample = candles(420).map((bar, i) => {
      price *= 1 + (Math.floor(i / 20) % 2 ? 0.05 : 0.005) * Math.sin(i * 1.37);
      return { ...bar, open: price, close: price, high: price * 1.001, low: price * 0.999 };
    });
    const id = datasetIdFrom(await harness.callTool('romaco_load_candles', {
      source: 'raw', symbol: 'REGIMES', timeframe: '1h', activate: false, rawCandles: sample,
    }));
    const result = await harness.callTool('romaco_analyze_market', { datasetId: id, research: { kind: 'models', horizon: 3 } });
    expect(result.isError).toBe(false);
    expect(result.raw.structuredContent).toMatchObject({ data: { research: {
      status: 'ok', kind: 'models',
      data: {
        maturity: 'experimental',
        garch: { holdout: expect.any(Number) },
        regimes: { holdoutLogLikelihoodPerBar: expect.any(Number) },
      },
    } } });
  });
});
