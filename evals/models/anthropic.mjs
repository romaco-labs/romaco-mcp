import Anthropic from '@anthropic-ai/sdk';

export const DEFAULT_LIVE_MODEL = 'claude-opus-5-5';

// USD per million tokens, used only to report what a live run cost.
const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

function toolResultContent(result) {
  const images = (result?.content ?? [])
    .filter((block) => block.type === 'image')
    .map((block) => ({
      type: 'image',
      source: { type: 'base64', media_type: block.mimeType, data: block.data },
    }));
  // Structured content is the evidence graders check claims against; fall back
  // to the text blocks for tools that only return text.
  const text = result?.structuredContent !== undefined
    ? JSON.stringify(result.structuredContent)
    : (result?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
  return [{ type: 'text', text: text || '(empty tool result)' }, ...images];
}

/**
 * Live model for OfflineAgentLoop: a real Claude model through the Messages API.
 *
 * The loop's transcript is provider-neutral and drops thinking blocks, so this
 * adapter keeps its own Messages-API history and replays assistant turns
 * unchanged. Use one instance per agent run.
 */
export class AnthropicAgentModel {
  constructor({
    tools,
    system,
    client = new Anthropic(),
    model = DEFAULT_LIVE_MODEL,
    effort = 'high',
    maxTokens = 16000,
  }) {
    if (!Array.isArray(tools) || tools.length === 0) {
      throw new Error('AnthropicAgentModel needs at least one MCP tool definition.');
    }
    this.client = client;
    this.model = model;
    this.effort = effort;
    this.maxTokens = maxTokens;
    this.system = system;
    this.tools = tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      input_schema: tool.inputSchema,
    }));
    this.history = [];
    this.consumed = 0;
    this.servedBy = null;
    this.usage = { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  }

  /** Append what the loop added since the previous call: the prompt, then tool results. */
  sync(messages) {
    // Within one run the transcript only grows. Anything else is a second run on
    // the same instance, which would send a history that ends on an assistant turn.
    if (messages.length <= this.consumed) {
      throw new Error('AnthropicAgentModel holds the history of one run; create a new instance per run.');
    }
    const toolResults = [];
    for (const message of messages.slice(this.consumed)) {
      if (message.role === 'user') {
        this.history.push({ role: 'user', content: message.content });
      } else if (message.role === 'tool') {
        toolResults.push({
          type: 'tool_result',
          tool_use_id: message.toolCallId,
          content: toolResultContent(message.result),
          ...(message.result?.isError ? { is_error: true } : {}),
        });
      }
      // Assistant entries are already in history with their original blocks.
    }
    // All results of one assistant turn go back in a single user message.
    if (toolResults.length) this.history.push({ role: 'user', content: toolResults });
    this.consumed = messages.length;
  }

  async complete({ messages }) {
    this.sync(messages);
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      thinking: { type: 'adaptive' },
      output_config: { effort: this.effort },
      cache_control: { type: 'ephemeral' },
      ...(this.system ? { system: this.system } : {}),
      tools: this.tools,
      messages: [...this.history],
    });

    this.servedBy = response.model;
    this.usage.requests += 1;
    this.usage.inputTokens += response.usage.input_tokens ?? 0;
    this.usage.outputTokens += response.usage.output_tokens ?? 0;
    this.usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    this.usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;

    if (response.stop_reason === 'refusal') {
      throw new Error(`Model declined the request (${response.stop_details?.category ?? 'no category'}).`);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new Error(`Model hit max_tokens (${this.maxTokens}) before finishing its turn.`);
    }

    this.history.push({ role: 'assistant', content: response.content });

    const toolCalls = response.content
      .filter((block) => block.type === 'tool_use')
      .map((block) => ({ id: block.id, name: block.name, arguments: block.input ?? {} }));
    // Text next to tool calls is narration; the loop accepts one or the other.
    if (toolCalls.length) return { toolCalls };

    return {
      finalText: response.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n'),
    };
  }

  /** Estimated cost in USD, or null for a model without a price entry. */
  costUsd() {
    const price = PRICES[this.model];
    if (!price) return null;
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = this.usage;
    return (
      inputTokens * price.input
      + outputTokens * price.output
      + cacheReadTokens * price.cacheRead
      + cacheWriteTokens * price.cacheWrite
    ) / 1_000_000;
  }
}
