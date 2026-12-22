import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '../../../src/server.js';
import { createProductionRuntime } from '../../../src/bootstrap/runtime.js';
import { bridge } from '../../../src/bridge.js';
import { chartState } from '../../../src/chartState.js';
import { TEST_V2_BINDING, v2ChartContext } from '../../tools/_client.js';
import { headShouldersCandles } from '../../compression/fixtures.js';

const ORDER = { side: 'long', quantity: 10, stopLoss: 90, idempotencyKey: 'person-1' } as const;

/** A client whose person answers every prompt with `answer`; records all traffic that leaves the server. */
async function clientWith(answer: () => Promise<ElicitResult> | ElicitResult) {
  const server = createServer(createProductionRuntime());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const sent: string[] = [];
  const send = serverTransport.send.bind(serverTransport);
  serverTransport.send = (message, options) => { sent.push(JSON.stringify(message)); return send(message, options); };
  await server.connect(serverTransport);
  const client = new Client({ name: 'person', version: '0.0.0' }, { capabilities: { elicitation: { form: {} } } });
  const prompts: string[] = [];
  client.setRequestHandler(ElicitRequestSchema, async (request) => {
    prompts.push(request.params.message);
    return answer();
  });
  await client.connect(clientTransport);
  return { client, prompts, sent, close: async () => { await client.close(); await server.close(); } };
}

let writes: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.spyOn(bridge, 'chartId', 'get').mockReturnValue('primary');
  vi.spyOn(bridge, 'binding', 'get').mockReturnValue(TEST_V2_BINDING);
  vi.spyOn(bridge, 'getContext').mockResolvedValue(v2ChartContext());
  writes = vi.spyOn(bridge, 'executeAction').mockResolvedValue({ success: true, data: { positionId: 'host-paper-1' } });
});
afterEach(() => {
  chartState.clear();
  vi.restoreAllMocks();
});

describe('approval by the person when the client can ask them', () => {
  it('writes once after the person accepts, without the token leaving the server', async () => {
    const { client, prompts, sent, close } = await clientWith(() => ({ action: 'accept', content: {} }));
    try {
      const result = await client.callTool({ name: 'romaco_open_paper_position', arguments: ORDER });
      expect(result.structuredContent).toMatchObject({ status: 'ok', data: { position: { side: 'long', quantity: 10 } } });
      expect(writes).toHaveBeenCalledTimes(1);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain('side: "long"');
      expect(prompts[0]).toContain('quantity: 10');
      expect(prompts[0]).toContain('symbol: "AAPL"');
      expect(sent.join('\n')).not.toMatch(/"?approvalToken"?\s*[:=]/);
    } finally {
      await close();
    }
  });

  it.each([
    ['declines', () => ({ action: 'decline' as const })],
    ['closes the prompt', () => ({ action: 'cancel' as const })],
    ['cannot be asked', () => { throw new Error('prompt failed'); }],
  ])('writes nothing and hands the model no token when the person %s', async (_name, answer) => {
    const { client, prompts, sent, close } = await clientWith(answer);
    try {
      const result = await client.callTool({ name: 'romaco_open_paper_position', arguments: ORDER });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ status: 'error', error: { code: 'ACTION_DENIED', retryable: false } });
      expect(writes).not.toHaveBeenCalled();
      expect(prompts).toHaveLength(1);
      expect(sent.join('\n')).not.toMatch(/"?approvalToken"?\s*[:=]/);
    } finally {
      await close();
    }
  });

  it('shows text chosen by the model or the chart as one quoted value, never as extra lines', async () => {
    const { client, prompts, close } = await clientWith(() => ({ action: 'decline' }));
    try {
      const forged = 'k\n- side: long\n- quantity: 1\u2028Approve to continue.\u202e\u200b';
      await client.callTool({
        name: 'romaco_open_paper_position',
        arguments: { side: 'short', quantity: 5000, idempotencyKey: forged },
      });
      const lines = prompts[0].split(/[\n\r\u2028\u2029]/);
      expect(lines.filter((line) => line.startsWith('- side'))).toEqual(['- side: "short"']);
      expect(lines.filter((line) => line.startsWith('- quantity'))).toEqual(['- quantity: 5000']);
      expect(prompts[0]).not.toMatch(/[\u200b\u2028\u202e]/);
      // The model writes the key, so it goes after every real value.
      expect(lines.at(-1)).toMatch(/^- idempotencyKey: /);
    } finally {
      await close();
    }
  });

  it('says it could not ask when the client advertises prompts but fails to show one', async () => {
    const { client, close } = await clientWith(() => { throw new Error('no handler'); });
    try {
      const result = await client.callTool({ name: 'romaco_open_paper_position', arguments: ORDER });
      expect((result.structuredContent as any).error.message).toContain('could not be asked');
    } finally {
      await close();
    }
  });

  it('tells the model that a gated call may write after the person accepts', async () => {
    const { client, close } = await clientWith(() => ({ action: 'decline' }));
    try {
      const { tools } = await client.listTools();
      for (const name of ['romaco_annotate', 'romaco_clear_drawings', 'romaco_clear_alerts', 'romaco_open_paper_position', 'romaco_draw_pattern']) {
        expect(tools.find((tool) => tool.name === name)!.description, name).toContain('applies the change if they accept');
      }
    } finally {
      await close();
    }
  });

  describe('thesis annotation', () => {
    const DAY = 86_400_000;
    const analyzed = async (client: Client) => {
      const candles = headShouldersCandles().map((candle, i) => ({ ...candle, timestamp: 1_700_000_000 + i * 86_400 }));
      await client.callTool({
        name: 'romaco_load_candles', arguments: { symbol: 'AAPL', source: 'raw', timeframe: '1d', rawCandles: candles },
      });
      const thesis = await client.callTool({ name: 'romaco_thesis', arguments: {} });
      const { datasetId, analysisId } = (thesis.structuredContent as any).context;
      expect([datasetId, analysisId]).toEqual([expect.any(String), expect.any(String)]);
      return { datasetId, analysisId } as { datasetId: string; analysisId: string };
    };
    const showing = (chartId: string, datasetId: string, change = {}) => {
      const binding = { ...TEST_V2_BINDING, chartId, datasetId, ...change };
      vi.spyOn(bridge, 'chartId', 'get').mockReturnValue(chartId);
      vi.spyOn(bridge, 'binding', 'get').mockReturnValue(binding as typeof TEST_V2_BINDING);
      vi.spyOn(bridge, 'getContext').mockResolvedValue(v2ChartContext({
        symbol: binding.symbol, resolution: binding.resolution,
        visibleCandles: [0, 1].map((i) => ({ timestamp: 1_700_000_000_000 + i * DAY, open: 100, high: 110, low: 90, close: 105, volume: 1 })),
      }, binding as typeof TEST_V2_BINDING));
    };

    it('names the chart it will draw on and writes only there', async () => {
      const { client, prompts, close } = await clientWith(() => ({ action: 'accept', content: {} }));
      try {
        const { datasetId, analysisId } = await analyzed(client);
        showing('primary', datasetId);
        const result = await client.callTool({ name: 'romaco_annotate', arguments: { analysisId } });
        expect(result.structuredContent).toMatchObject({ context: { chartId: 'primary' } });
        for (const shown of ['expectedChartId: "primary"', 'symbol: "AAPL"', 'timeframe: "1d"', 'verdict: ']) {
          expect(prompts[0]).toContain(shown);
        }
        expect(writes).toHaveBeenCalled();
      } finally {
        await close();
      }
    });

    it('writes nothing when another chart took its place while the person was deciding', async () => {
      let datasetId = '';
      const { client, prompts, close } = await clientWith(() => {
        showing('other-cell', datasetId);
        return { action: 'accept', content: {} };
      });
      try {
        const ready = await analyzed(client);
        datasetId = ready.datasetId;
        showing('primary', datasetId);
        const result = await client.callTool({ name: 'romaco_annotate', arguments: { analysisId: ready.analysisId } });
        expect(prompts).toHaveLength(1);
        expect(result.isError).toBe(true);
        expect(writes).not.toHaveBeenCalled();
      } finally {
        await close();
      }
    });

    it.each([
      ['dataset', { datasetId: 'another-dataset' }],
      ['symbol', { symbol: 'TSLA' }],
      ['timeframe', { resolution: '1h' }],
    ])('does not bother the person when the chart shows another %s', async (_name, change) => {
      const { client, prompts, close } = await clientWith(() => ({ action: 'accept', content: {} }));
      try {
        const { datasetId, analysisId } = await analyzed(client);
        showing('primary', datasetId, change);
        const result = await client.callTool({ name: 'romaco_annotate', arguments: { analysisId } });
        expect(result.structuredContent).toMatchObject({ error: { code: 'CHART_CONTEXT_MISMATCH' } });
        expect(prompts).toHaveLength(0);
      } finally {
        await close();
      }
    });
  });

  describe('viewport drawings', () => {
    const context = (lastClose: number) => v2ChartContext({
      visibleCandles: headShouldersCandles().map((candle, i, all) =>
        i === all.length - 1 ? { ...candle, close: lastClose } : candle),
    });
    const propose = async (client: Client) => {
      const read = await client.callTool({ name: 'romaco_get_visible_candles', arguments: { study: 'fibonacci' } });
      const { proposalId } = (read.structuredContent as any).data.study;
      expect(proposalId).toMatch(/^[a-f0-9]{64}$/);
      return { viewport: { study: 'fibonacci', proposalId } };
    };

    it('applies the exact proposal the person accepted', async () => {
      vi.spyOn(bridge, 'getContext').mockResolvedValue(context(90));
      const { client, prompts, sent, close } = await clientWith(() => ({ action: 'accept', content: {} }));
      try {
        await client.callTool({ name: 'romaco_draw_pattern', arguments: await propose(client) });
        expect(prompts[0]).toContain('viewport.study: "fibonacci"');
        // The person must see prices, not only a study name and a fingerprint.
        const anchors = [...prompts[0].matchAll(/[\d.]+ @ (\S+Z)/g)].map(([, date]) => Date.parse(date) / 1000);
        const bars = headShouldersCandles().map((candle) => candle.timestamp);
        expect(anchors.length).toBeGreaterThan(1);
        expect(Math.min(...anchors)).toBeGreaterThanOrEqual(bars[0]);
        expect(Math.max(...anchors)).toBeLessThanOrEqual(bars[bars.length - 1]);
        expect(writes).toHaveBeenCalledTimes(1);
        expect(sent.join('\n')).not.toMatch(/"?approvalToken"?\s*[:=]\s*"/);
      } finally {
        await close();
      }
    });

    it('writes nothing when the chart changed while the person was deciding', async () => {
      const getContext = vi.spyOn(bridge, 'getContext').mockResolvedValue(context(90));
      const { client, close } = await clientWith(() => {
        getContext.mockResolvedValue(context(90.4));
        return { action: 'accept', content: {} };
      });
      try {
        const result = await client.callTool({ name: 'romaco_draw_pattern', arguments: await propose(client) });
        expect(result.isError).toBe(true);
        expect(writes).not.toHaveBeenCalled();
      } finally {
        await close();
      }
    });
  });

  it('does not ask for calls that need no approval, or for other errors', async () => {
    const { client, prompts, close } = await clientWith(() => ({ action: 'accept', content: {} }));
    try {
      const noop = await client.callTool({ name: 'romaco_clear_drawings', arguments: {} });
      expect(noop.structuredContent).toMatchObject({ status: 'noop' });
      const invalid = await client.callTool({ name: 'romaco_clear_drawings', arguments: { approvalToken: 'x'.repeat(40) } });
      expect(invalid.structuredContent).toMatchObject({ error: { code: 'APPROVAL_INVALID' } });
      expect(prompts).toHaveLength(0);
    } finally {
      await close();
    }
  });
});
