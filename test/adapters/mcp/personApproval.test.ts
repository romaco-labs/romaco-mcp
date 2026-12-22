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
      expect(prompts[0]).toContain('side: long');
      expect(prompts[0]).toContain('quantity: 10');
      expect(prompts[0]).toContain('symbol: AAPL');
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
        expect(prompts[0]).toContain('viewport.study: fibonacci');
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
