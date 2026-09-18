function copy(value) {
  return structuredClone(value);
}

function requireToolCall(value) {
  if (!value || typeof value !== 'object') throw new Error('Agent model returned an invalid tool call.');
  if (typeof value.id !== 'string' || !value.id) throw new Error('Agent tool call needs a stable id.');
  if (typeof value.name !== 'string' || !value.name) throw new Error('Agent tool call needs a tool name.');
  if (!value.arguments || typeof value.arguments !== 'object' || Array.isArray(value.arguments)) {
    throw new Error(`Agent tool call ${value.id} needs object arguments.`);
  }
  return { id: value.id, name: value.name, arguments: copy(value.arguments) };
}

/** Provider-neutral tool loop used by offline eval model adapters. */
export class OfflineAgentLoop {
  constructor({ model, allowedTools, maxTurns = 8, maxToolCalls = 8 }) {
    if (!model || typeof model.complete !== 'function') {
      throw new Error('OfflineAgentLoop needs a model with complete().');
    }
    if (!Number.isInteger(maxTurns) || maxTurns <= 0) {
      throw new Error('OfflineAgentLoop maxTurns must be a positive integer.');
    }
    if (!Number.isInteger(maxToolCalls) || maxToolCalls <= 0) {
      throw new Error('OfflineAgentLoop maxToolCalls must be a positive integer.');
    }
    this.model = model;
    this.allowedTools = allowedTools ? new Set(allowedTools) : null;
    this.maxTurns = maxTurns;
    this.maxToolCalls = maxToolCalls;
  }

  async run({ prompt, callTool }) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Agent prompt cannot be empty.');
    if (typeof callTool !== 'function') throw new Error('Agent loop needs callTool().');

    const started = performance.now();
    const transcript = [{ role: 'user', content: prompt }];
    const seenCallIds = new Set();
    let toolCallCount = 0;

    for (let turn = 0; turn < this.maxTurns; turn += 1) {
      const response = await this.model.complete({ messages: copy(transcript) });
      const toolCalls = Array.isArray(response?.toolCalls)
        ? response.toolCalls.map(requireToolCall)
        : [];
      const finalText = typeof response?.finalText === 'string' ? response.finalText.trim() : '';

      if (toolCalls.length && finalText) {
        throw new Error('Agent model cannot return tool calls and final text together.');
      }
      if (toolCalls.length) {
        if (toolCallCount + toolCalls.length > this.maxToolCalls) {
          throw new Error(`Agent exceeded ${this.maxToolCalls} tool calls.`);
        }
        for (const toolCall of toolCalls) {
          if (seenCallIds.has(toolCall.id)) throw new Error(`Duplicate agent tool-call id: ${toolCall.id}`);
          if (this.allowedTools && !this.allowedTools.has(toolCall.name)) {
            throw new Error(`Agent requested forbidden tool: ${toolCall.name}`);
          }
          seenCallIds.add(toolCall.id);
        }

        transcript.push({ role: 'assistant', toolCalls: copy(toolCalls) });
        for (const toolCall of toolCalls) {
          const result = await callTool(toolCall.name, toolCall.arguments);
          transcript.push({
            role: 'tool',
            toolCallId: toolCall.id,
            name: toolCall.name,
            result: copy(result),
          });
          toolCallCount += 1;
        }
        continue;
      }

      if (finalText) {
        transcript.push({ role: 'assistant', content: finalText });
        return {
          transcript,
          finalAnswer: finalText,
          toolCallCount,
          turns: turn + 1,
          durationMs: performance.now() - started,
        };
      }
      throw new Error('Agent model returned neither tool calls nor final text.');
    }

    throw new Error(`Agent exceeded ${this.maxTurns} turns without a final answer.`);
  }
}
