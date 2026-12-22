import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { session } from '../../../src/session.js';
import { doubleTopCandles } from '../../compression/fixtures.js';
import { createTestClient } from '../../tools/_client.js';

type Harness = Awaited<ReturnType<typeof createTestClient>>;

describe('romaco_find_levels contract', () => {
  let harness: Harness;

  beforeEach(async () => {
    session.clear();
    harness = await createTestClient();
  });

  afterEach(async () => {
    session.clear();
    await harness.close();
  });

  it('preserves legacy level text and correlates one stable analysis artifact', async () => {
    await harness.callTool('romaco_load_candles', {
      datasetId: 'dataset-levels-1h',
      source: 'raw',
      symbol: 'LEVELS',
      timeframe: '1h',
      rawCandles: doubleTopCandles(),
    });

    const analysis = await harness.callTool('romaco_analyze_market');
    const result = await harness.callTool('romaco_find_levels');
    const analysisData = (analysis.raw.structuredContent as any).data;
    const structured = result.raw.structuredContent as any;
    const details = [
      ...structured.data.levels.detail.support,
      ...structured.data.levels.detail.resistance,
    ];

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toEqual(structured.data.levels);
    expect(structured).toMatchObject({
      status: 'ok',
      data: {
        analysisId: analysisData.analysisId,
        datasetId: 'dataset-levels-1h',
        levels: {
          support: expect.any(Array),
          resistance: expect.any(Array),
          detail: { support: expect.any(Array), resistance: expect.any(Array) },
        },
      },
      context: {
        analysisId: analysisData.analysisId,
        datasetId: 'dataset-levels-1h',
        symbol: 'LEVELS',
        timeframe: '1h',
      },
    });
    for (const detail of details) {
      expect(detail.strength).toBeGreaterThanOrEqual(0);
      expect(detail.strength).toBeLessThanOrEqual(1);
    }
  });

  it('returns structured recovery when no active dataset exists', async () => {
    const result = await harness.callTool('romaco_find_levels');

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
    expect(tools.tools.find((tool) => tool.name === 'romaco_find_levels')?.outputSchema)
      .toMatchObject({ type: 'object', additionalProperties: false });
  });
});
