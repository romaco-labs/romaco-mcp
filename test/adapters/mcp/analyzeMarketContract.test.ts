import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { session } from '../../../src/session.js';
import { createTestClient } from '../../tools/_client.js';

function candles(count = 120) {
  return Array.from({ length: count }, (_, index) => ({
    timestamp: 1_700_000_000 + index * 3_600,
    open: 100 + index * 0.1,
    high: 101 + index * 0.1,
    low: 99 + index * 0.1,
    close: 100.5 + index * 0.1,
    volume: 1_000 + index,
  }));
}

type Harness = Awaited<ReturnType<typeof createTestClient>>;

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
    await harness.callTool('romaco_load_candles', {
      datasetId: 'dataset-aapl-1h',
      source: 'raw',
      symbol: 'AAPL',
      timeframe: '1h',
      rawCandles: candles(),
    });

    const first = await harness.callTool('romaco_analyze_market');
    const second = await harness.callTool('romaco_analyze_market');
    const structured = first.raw.structuredContent as any;

    expect(first.isError).toBe(false);
    expect(JSON.parse(first.text)).toEqual(structured.data.summary);
    expect(structured).toMatchObject({
      status: 'ok',
      data: {
        analysisId: expect.stringMatching(/^analysis_/),
        datasetId: 'dataset-aapl-1h',
        engine: 'local',
        degradedFrom: null,
        summary: { meta: { candle_count: 120 } },
      },
      context: {
        analysisId: expect.stringMatching(/^analysis_/),
        datasetId: 'dataset-aapl-1h',
        symbol: 'AAPL',
        timeframe: '1h',
      },
    });
    expect((second.raw.structuredContent as any).data.analysisId)
      .toBe(structured.data.analysisId);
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

  it('advertises a strict output schema', async () => {
    const tools = await harness.client.listTools();
    expect(tools.tools.find((tool) => tool.name === 'romaco_analyze_market')?.outputSchema)
      .toMatchObject({ type: 'object', additionalProperties: false });
  });
});
