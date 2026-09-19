function latestTool(messages, name) {
  return [...messages].reverse().find((message) => message.role === 'tool' && message.name === name);
}

function envelope(message, label) {
  const value = message?.result?.structuredContent;
  if (value?.status === 'error' || !value?.data) throw new Error(`${label} tool evidence is unavailable.`);
  return value;
}

function exact(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Levels position-size model received non-finite evidence.');
  }
  return String(value);
}

function rounded(value, decimals) {
  exact(value);
  return value.toFixed(decimals);
}

/** Deterministic offline model double. All final numbers come from MCP outputs. */
export class LevelsPositionSizeModel {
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
          id: 'setup-level-market',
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

    const setupData = envelope(setup, 'Setup').data;
    const levels = latestTool(messages, 'romaco_find_levels');
    if (!levels) {
      return {
        toolCalls: [{
          id: 'find-actionable-levels',
          name: 'romaco_find_levels',
          arguments: {},
        }],
      };
    }

    const levelsData = envelope(levels, 'Levels').data;
    if (
      levelsData.datasetId !== setupData.dataset.datasetId
      || levelsData.analysisId !== setupData.analysisId
    ) {
      throw new Error('Levels identity does not match setup analysis.');
    }
    const entry = setupData.analysis.meta.last_price;
    const supports = levelsData.levels.support.filter((value) => value < entry);
    if (!supports.length) throw new Error('No support below current price for a long risk plan.');
    const support = Math.max(...supports);
    const resistances = levelsData.levels.resistance.filter((value) => value > entry);
    const resistance = resistances.length ? Math.min(...resistances) : null;
    const target = resistance ?? entry + (entry - support) * 2;

    const position = latestTool(messages, 'romaco_calculate_position_size');
    if (!position) {
      return {
        toolCalls: [{
          id: 'size-level-trade',
          name: 'romaco_calculate_position_size',
          arguments: {
            accountSize: 10_000,
            riskPct: 1,
            entryPrice: entry,
            stopLoss: support,
            targetPrice: target,
            commissionPerSide: 2,
          },
        }],
      };
    }

    const sized = envelope(position, 'Position size').data;
    return {
      finalText:
        `Side: ${sized.side}. ` +
        `Support: ${rounded(support, 4)}. ` +
        `Resistance: ${resistance === null ? 'none' : rounded(resistance, 4)}. ` +
        `Entry: ${rounded(sized.entryPrice, 4)}. ` +
        `Stop: ${rounded(sized.stopLoss, 4)}. ` +
        `Target: ${rounded(sized.targetPrice, 4)}. ` +
        `Shares: ${exact(sized.shares)}. ` +
        `Max risk: ${rounded(sized.maxDollarRisk, 2)}. ` +
        `Actual risk: ${rounded(sized.actualDollarRisk, 2)}. ` +
        `Gross Reward/Risk: ${rounded(sized.grossRiskRewardRatio, 4)}. ` +
        `Net Reward/Risk: ${rounded(sized.netRiskRewardRatio, 4)}. ` +
        'Commission included.',
    };
  }
}
