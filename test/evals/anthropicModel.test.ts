import { describe, expect, it, vi } from 'vitest';
import { AnthropicAgentModel } from '../../evals/models/anthropic.mjs';
import { OfflineAgentLoop } from '../../evals/harness/agent-loop.mjs';

function stubClient(responses: any[]) {
  const create = vi.fn(async () => responses.shift());
  return { client: { messages: { create } } as any, create };
}

function response(content: any[], stop_reason = 'end_turn', usage: any = { input_tokens: 10, output_tokens: 5 }) {
  return { model: 'claude-opus-5-5', content, stop_reason, usage };
}

const TOOLS = [{ name: 'romaco_detect_patterns', description: 'Detect patterns', inputSchema: { type: 'object', properties: {} } }];

describe('AnthropicAgentModel', () => {
  it('sends the prompt with adaptive thinking, explicit effort and mapped tools', async () => {
    const { client, create } = stubClient([response([{ type: 'text', text: 'done' }])]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS, system: 'SYS' });
    const result = await model.complete({ messages: [{ role: 'user', content: 'hello' }] });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
      cache_control: { type: 'ephemeral' },
      system: 'SYS',
      tools: [{ name: 'romaco_detect_patterns', description: 'Detect patterns', input_schema: { type: 'object', properties: {} } }],
      messages: [{ role: 'user', content: 'hello' }],
    });
    expect(result).toEqual({ finalText: 'done' });
  });

  it('returns only tool calls when the turn has thinking, text and tool_use', async () => {
    const { client } = stubClient([
      response([
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'text', text: 'Let me check.' },
        { type: 'tool_use', id: 'toolu_1', name: 'romaco_detect_patterns', input: {} },
      ], 'tool_use'),
    ]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });
    const result = await model.complete({ messages: [{ role: 'user', content: 'q' }] });

    expect(result).toEqual({
      toolCalls: [{ id: 'toolu_1', name: 'romaco_detect_patterns', arguments: {} }],
    });
  });

  it('replays the assistant turn unchanged and groups tool results in one user message', async () => {
    const C1 = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'tool_use', id: 'toolu_1', name: 'a', input: { x: 1 } },
      { type: 'tool_use', id: 'toolu_2', name: 'b', input: {} },
    ];
    const { client, create } = stubClient([
      response(C1, 'tool_use'),
      response([{ type: 'text', text: 'final' }]),
    ]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });
    const M1 = [{ role: 'user', content: 'q' }];
    await model.complete({ messages: M1 });
    const M2 = [
      ...M1,
      { role: 'assistant', toolCalls: [] },
      { role: 'tool', toolCallId: 'toolu_1', name: 'a', result: { structuredContent: { status: 'ok', data: { v: 1 } } } },
      { role: 'tool', toolCallId: 'toolu_2', name: 'b', result: { isError: true, content: [{ type: 'text', text: 'boom' }] } },
    ];
    await model.complete({ messages: M2 });

    expect(create.mock.calls[1][0].messages).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: C1 },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: JSON.stringify({ status: 'ok', data: { v: 1 } }) }] },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'boom' }], is_error: true },
      ] },
    ]);
    expect(create.mock.calls[0][0].messages).toEqual([{ role: 'user', content: 'q' }]);
  });

  it('passes chart images from tool results as image blocks', async () => {
    const { client, create } = stubClient([
      response([{ type: 'tool_use', id: 'toolu_1', name: 'a', input: {} }], 'tool_use'),
      response([{ type: 'text', text: 'seen' }]),
    ]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });
    await model.complete({ messages: [{ role: 'user', content: 'q' }] });
    await model.complete({
      messages: [
        { role: 'user', content: 'q' },
        { role: 'assistant', toolCalls: [{ id: 'toolu_1', name: 'a', arguments: {} }] },
        {
          role: 'tool',
          toolCallId: 'toolu_1',
          name: 'a',
          result: { content: [{ type: 'text', text: 'snapshot' }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] },
        },
      ],
    });

    expect(create.mock.calls[1][0].messages[2]).toEqual({
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'toolu_1',
        content: [
          { type: 'text', text: 'snapshot' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        ],
      }],
    });
  });

  it('throws when the model declines', async () => {
    const { client } = stubClient([{ ...response([], 'refusal'), stop_details: { category: 'cyber' } }]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });

    const failure = model.complete({ messages: [{ role: 'user', content: 'q' }] });
    await expect(failure).rejects.toThrow(Error);
    await expect(failure).rejects.toThrow(/declined/);
    await expect(failure).rejects.toThrow(/cyber/);
  });

  it('throws when the turn is cut by max_tokens', async () => {
    const { client } = stubClient([response([{ type: 'text', text: 'partial' }], 'max_tokens')]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });

    await expect(model.complete({ messages: [{ role: 'user', content: 'q' }] }))
      .rejects.toThrow(/max_tokens/);
  });

  it('accumulates usage and estimates cost', async () => {
    const { client } = stubClient([
      response(
        [{ type: 'tool_use', id: 't1', name: 'a', input: {} }],
        'tool_use',
        { input_tokens: 600, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 },
      ),
      response(
        [{ type: 'text', text: 'ok' }],
        'end_turn',
        { input_tokens: 400, output_tokens: 300, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 },
      ),
    ]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });
    await model.complete({ messages: [{ role: 'user', content: 'q' }] });
    await model.complete({
      messages: [
        { role: 'user', content: 'q' },
        { role: 'assistant', toolCalls: [{ id: 't1', name: 'a', arguments: {} }] },
        { role: 'tool', toolCallId: 't1', name: 'a', result: { content: [{ type: 'text', text: 'r' }] } },
      ],
    });

    expect(model.usage).toEqual({
      requests: 2,
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 2000,
      cacheWriteTokens: 100,
    });
    expect(model.servedBy).toBe('claude-opus-5-5');
    expect(model.costUsd()).toBeCloseTo(0.0149, 6);
    expect(new AnthropicAgentModel({ client, tools: TOOLS, model: 'some-other-model' }).costUsd()).toBeNull();
  });

  it('rejects an empty tool list', () => {
    const { client } = stubClient([]);

    expect(() => new AnthropicAgentModel({ client, tools: [] })).toThrow(/at least one MCP tool/);
  });

  it('drives OfflineAgentLoop end to end with a stub client', async () => {
    const { client, create } = stubClient([
      response([{ type: 'tool_use', id: 'toolu_1', name: 'romaco_detect_patterns', input: {} }], 'tool_use'),
      response([{ type: 'text', text: 'No patterns.' }]),
    ]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });
    const loop = new OfflineAgentLoop({ model, allowedTools: ['romaco_detect_patterns'] });
    const callTool = vi.fn(async () => ({ structuredContent: { status: 'ok', data: { patterns: [] } } }));

    const run = await loop.run({ prompt: 'Any patterns?', callTool });

    expect(run.finalAnswer).toBe('No patterns.');
    expect(run.toolCallCount).toBe(1);
    expect(callTool).toHaveBeenCalledWith('romaco_detect_patterns', {});
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].messages).toHaveLength(3);
  });

  it('refuses to be reused for a second run', async () => {
    const { client } = stubClient([response([{ type: 'text', text: 'Done.' }])]);
    const model = new AnthropicAgentModel({ client, tools: TOOLS });

    await model.complete({ messages: [{ role: 'user', content: 'first run' }] });

    await expect(model.complete({ messages: [{ role: 'user', content: 'second run' }] }))
      .rejects.toThrow(/new instance per run/);
  });
});
