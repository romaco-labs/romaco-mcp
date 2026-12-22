function latestTool(messages, name) {
  return [...messages].reverse().find((message) => message.role === 'tool' && message.name === name);
}

function exact(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Directional thesis model received non-finite setup evidence.');
  }
  return String(value);
}

/** Deterministic offline model double. Values are copied only from MCP structured output. */
export class DirectionalThesisModel {
  constructor({ symbol, timeframe, candles }) {
    this.symbol = symbol;
    this.timeframe = timeframe;
    this.candles = structuredClone(candles);
  }

  async complete({ messages }) {
    const setup = latestTool(messages, 'romaco_setup_chart');
    if (!setup) {
      return {
        toolCalls: [{
          id: 'setup-directional-market',
          name: 'romaco_setup_chart',
          arguments: {
            symbol: this.symbol,
            preset: 'clean',
            timeframe: this.timeframe,
            source: 'raw',
            rawCandles: structuredClone(this.candles),
          },
        }],
      };
    }

    const setupEnvelope = setup.result?.structuredContent;
    if (setupEnvelope?.status === 'error' || !setupEnvelope?.data?.analysisId) {
      throw new Error('Directional setup did not produce an analysisId.');
    }
    const thesis = latestTool(messages, 'romaco_thesis');
    if (!thesis) {
      return {
        toolCalls: [{
          id: 'read-directional-thesis',
          name: 'romaco_thesis',
          arguments: { analysisId: setupEnvelope.data.analysisId },
        }],
      };
    }

    const thesisEnvelope = thesis.result?.structuredContent;
    const data = thesisEnvelope?.data;
    const trade = data?.thesis;
    if (thesisEnvelope?.status === 'error' || !trade?.setup) {
      throw new Error('Directional thesis did not produce a supported setup.');
    }

    return {
      finalText:
        `Verdict: ${trade.verdict}. ` +
        `Entry: ${exact(trade.setup.entry)}. ` +
        `Stop: ${exact(trade.setup.stop)}. ` +
        `Target: ${exact(trade.setup.target)}. ` +
        `Reward/Risk: ${exact(trade.setup.rr)}. ` +
        `Confidence: ${exact(trade.confidence)}.`,
    };
  }
}
