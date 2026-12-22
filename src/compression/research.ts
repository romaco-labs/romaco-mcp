import type { Candle } from './types.js';

type BreakoutSide = 'above' | 'below';
export interface FalseBreakout {
  side: BreakoutSide;
  level: number;
  breakoutBar: number;
  confirmationBar: number;
}

/** The range always ends before the breakout bar. Confirmation only consumes completed bars. */
export function detectFalseBreakouts(
  candles: readonly Candle[],
  lookback: number,
  confirmWithin: number,
  minimumExcursion = 0,
): FalseBreakout[] {
  const pending: Partial<Record<BreakoutSide, { level: number; index: number; timestamp: number }>> = {};
  const events: FalseBreakout[] = [];
  for (let index = lookback; index < candles.length; index++) {
    const bar = candles[index];
    const prior = candles.slice(index - lookback, index);
    for (const side of ['above', 'below'] as const) {
      const previous = pending[side];
      const backInside = (level: number) => side === 'above' ? bar.close <= level : bar.close >= level;
      if (previous && index - previous.index <= confirmWithin) {
        if (backInside(previous.level)) {
          events.push({ side, level: previous.level, breakoutBar: previous.timestamp, confirmationBar: bar.timestamp });
          delete pending[side];
        }
        continue;
      }
      if (previous) delete pending[side];
      const level = side === 'above'
        ? Math.max(...prior.map(item => item.high))
        : Math.min(...prior.map(item => item.low));
      const displacement = side === 'above' ? bar.high - level : level - bar.low;
      const throughLevel = displacement > Math.abs(level) * minimumExcursion;
      if (!throughLevel) continue;
      if (backInside(level)) {
        events.push({ side, level, breakoutBar: bar.timestamp, confirmationBar: bar.timestamp });
      } else {
        pending[side] = { level, index, timestamp: bar.timestamp };
      }
    }
  }
  return events;
}

export interface VolumeDivergence {
  priorPeakBar: number;
  peakBar: number;
  confirmationBar: number;
  priceIncrease: number;
  volumeDecrease: number;
}

/** Measure higher swing highs on lower volume. Two later bars confirm each swing. */
export function detectVolumeDivergence(candles: readonly Candle[]): VolumeDivergence[] {
  let previous: Candle | null = null;
  const events: VolumeDivergence[] = [];
  for (let i = 2; i + 2 < candles.length; i++) {
    const candidate = candles[i];
    if (![candles[i - 2], candles[i - 1], candles[i + 1], candles[i + 2]]
      .every(bar => candidate.high > bar.high)) continue;
    if (previous && candidate.high > previous.high && previous.high > 0 &&
        candidate.volume > 0 && previous.volume > candidate.volume) {
      events.push({
        priorPeakBar: previous.timestamp, peakBar: candidate.timestamp,
        confirmationBar: candles[i + 2].timestamp,
        priceIncrease: candidate.high / previous.high - 1,
        volumeDecrease: 1 - candidate.volume / previous.volume,
      });
    }
    previous = candidate;
  }
  return events;
}

export function drawdown(closes: readonly number[]) {
  let peak = closes[0];
  let maximumLoss = 0;
  for (const close of closes) {
    peak = Math.max(peak, close);
    maximumLoss = Math.max(maximumLoss, 1 - close / peak);
  }
  return { maximumLoss, currentLoss: 1 - closes[closes.length - 1] / peak, peak };
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Adjacent-window mean-shift score. Descriptive candidate ranking, not a p-value. */
export function detectMeanShifts(returns: readonly number[], window: number) {
  const events: { index: number; confirmedIndex: number; score: number; meanBefore: number; meanAfter: number }[] = [];
  for (let split = window; split + window <= returns.length; split++) {
    const before = returns.slice(split - window, split);
    const after = returns.slice(split, split + window);
    const meanBefore = mean(before);
    const meanAfter = mean(after);
    const centeredSquares = (sample: readonly number[], center: number) =>
      sample.reduce((sum, value) => sum + (value - center) ** 2, 0);
    const variance = (centeredSquares(before, meanBefore) + centeredSquares(after, meanAfter)) / (2 * window - 2);
    if (variance <= 0) continue;
    const score = Math.abs(meanAfter - meanBefore) / Math.sqrt(2 * variance / window);
    if (score >= 3) {
      events.push({ index: split, confirmedIndex: split + window - 1, score, meanBefore, meanAfter });
      split += window - 1;
    }
  }
  return events;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x524f4d41;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function quantile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const index = Math.floor(position);
  return sorted[index] + (sorted[Math.ceil(position)] - sorted[index]) * (position - index);
}

export function simpleReturns(closes: readonly number[]): number[] {
  return closes.slice(1).map((close, index) => close / closes[index] - 1);
}

/** Lower tail of equally weighted historical return observations. Losses are positive fractions. */
export function historicalLoss(returns: readonly number[], confidence: number) {
  const sorted = Array.from(returns).sort((a, b) => a - b);
  const tailMass = (1 - confidence) * sorted.length;
  let loss = 0;
  for (let i = 0; i < Math.ceil(tailMass); i++) {
    loss -= sorted[i] * Math.min(1, tailMass - i);
  }
  return { var: Math.max(0, -quantile(sorted, 1 - confidence)), expectedShortfall: Math.max(0, loss / tailMass) };
}

export function runEmpiricalRisk(
  returns: readonly number[],
  horizon: number,
  confidence: number,
  simulations: number,
  seed: number,
  lossThreshold: number,
) {
  const random = seededRandom(seed);
  const sample = () => returns[Math.floor(random() * returns.length)];
  const paths = new Array<number>(simulations);
  const means = new Array<number>(simulations);
  for (let iteration = 0; iteration < simulations; iteration++) {
    let equity = 1;
    for (let bar = 0; bar < horizon; bar++) equity *= 1 + sample();
    paths[iteration] = equity - 1;
    let total = 0;
    for (let i = 0; i < returns.length; i++) total += sample();
    means[iteration] = total / returns.length;
  }
  paths.sort((a, b) => a - b);
  means.sort((a, b) => a - b);
  const alpha = (1 - confidence) / 2;
  const thresholdReturn = -lossThreshold;
  let conditioned = 0;
  let observedLosses = 0;
  for (let index = 1; index < returns.length; index++) {
    if (returns[index - 1] > thresholdReturn) continue;
    conditioned++;
    if (returns[index] <= thresholdReturn) observedLosses++;
  }
  return {
    simulation: {
      lower: quantile(paths, alpha), median: quantile(paths, 0.5), upper: quantile(paths, 1 - alpha),
      lossFrequency: paths.filter(value => value <= thresholdReturn).length / simulations,
    },
    meanReturnInterval: { lower: quantile(means, alpha), estimate: mean(returns), upper: quantile(means, 1 - alpha) },
    conditionalLoss: {
      conditioned, observedLosses, frequency: conditioned === 0 ? null : observedLosses / conditioned,
    },
    oneBarHistoricalLoss: historicalLoss(returns, confidence),
  };
}
