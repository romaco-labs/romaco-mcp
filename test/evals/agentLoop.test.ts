import { describe, expect, it, vi } from 'vitest';
import { OfflineAgentLoop } from '../../evals/harness/agent-loop.mjs';

describe('OfflineAgentLoop', () => {
  it('correlates one model tool request, tool result, and final answer', async () => {
    const complete = vi.fn(async ({ messages }) => {
      const toolResult = messages.find((message: any) => message.role === 'tool');
      return toolResult
        ? { finalText: `Observed: ${toolResult.result.structuredContent.data.value}.` }
        : { toolCalls: [{ id: 'call_1', name: 'read_value', arguments: { key: 'close' } }] };
    });
    const callTool = vi.fn(async () => ({
      structuredContent: { status: 'ok', data: { value: 42 }, error: null, context: {}, warnings: [] },
    }));
    const result = await new OfflineAgentLoop({
      model: { complete },
      allowedTools: ['read_value'],
      maxToolCalls: 1,
    }).run({ prompt: 'Read one exact value and report it.', callTool });

    expect(result.finalAnswer).toBe('Observed: 42.');
    expect(result.toolCallCount).toBe(1);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.transcript.map((message) => message.role))
      .toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(result.transcript[2]).toMatchObject({
      toolCallId: 'call_1',
      name: 'read_value',
      result: { structuredContent: { data: { value: 42 } } },
    });
  });

  it('fails closed on forbidden tools and tool-call budget overflow', async () => {
    expect(() => new OfflineAgentLoop({ model: { complete: vi.fn() }, maxTurns: 0 }))
      .toThrow(/maxTurns must be a positive integer/);
    const forbidden = new OfflineAgentLoop({
      model: {
        complete: async () => ({
          toolCalls: [{ id: 'bad_1', name: 'write_chart', arguments: {} }],
        }),
      },
      allowedTools: ['read_value'],
    });
    await expect(forbidden.run({ prompt: 'Read safely.', callTool: vi.fn() }))
      .rejects.toThrow(/forbidden tool: write_chart/);

    const overflow = new OfflineAgentLoop({
      model: {
        complete: async () => ({
          toolCalls: [
            { id: 'read_1', name: 'read_value', arguments: {} },
            { id: 'read_2', name: 'read_value', arguments: {} },
          ],
        }),
      },
      allowedTools: ['read_value'],
      maxToolCalls: 1,
    });
    await expect(overflow.run({ prompt: 'Read once.', callTool: vi.fn() }))
      .rejects.toThrow(/exceeded 1 tool calls/);
  });
});
