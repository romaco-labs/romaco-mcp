import { describe, expect, it } from 'vitest';
import { detectFalseBreakouts, detectVolumeDivergence, drawdown, historicalLoss, runEmpiricalRisk } from '../../src/compression/research.js';
import { alignCandles, matchHistoricalReturns, studyEvents } from '../../src/compression/researchSeries.js';
import { fitGarch, fitLossModels, fitVolatilityRegimes } from '../../src/compression/researchModels.js';

const bar = (timestamp: number, high: number, low: number, close: number, volume = 100) =>
  ({ timestamp, open: close, high, low, close, volume });

describe('research calculations', () => {
  it('confirms a failed breakout only after returning inside the old range', () => {
    const range = [bar(1, 11, 8, 10), bar(2, 11, 8, 10), bar(3, 11, 8, 10)];
    const breakout = bar(4, 13, 10, 12);
    expect(detectFalseBreakouts([...range, breakout], 3, 2)).toEqual([]);
    expect(detectFalseBreakouts([...range, breakout, bar(5, 12, 10, 11)], 3, 2)).toEqual([
      { side: 'above', level: 11, breakoutBar: 4, confirmationBar: 5 },
    ]);
  });

  it('emits a volume divergence only after the second peak is confirmed', () => {
    const first = [bar(1, 7, 5, 6), bar(2, 8, 5, 6), bar(3, 10, 6, 9, 200), bar(4, 8, 5, 7), bar(5, 8, 5, 7)];
    const second = [bar(6, 12, 8, 11, 100), bar(7, 9, 5, 6), bar(8, 8, 5, 6)];
    expect(detectVolumeDivergence([...first, ...second.slice(0, 2)])).toEqual([]);
    expect(detectVolumeDivergence([...first, ...second])).toMatchObject([
      { priorPeakBar: 3, peakBar: 6, confirmationBar: 8, volumeDecrease: 0.5 },
    ]);
  });

  it('separates maximum and current drawdown', () => {
    const result = drawdown([100, 120, 90, 108]);
    expect(result.peak).toBe(120);
    expect(result.maximumLoss).toBeCloseTo(0.25);
    expect(result.currentLoss).toBeCloseTo(0.1);
  });

  it('repeats resampling exactly for the same seed and keeps tail losses positive', () => {
    const returns = [-0.2, -0.04, 0.01, 0.02, 0.06];
    const a = runEmpiricalRisk(returns, 5, 0.95, 500, 42, 0.01);
    expect(runEmpiricalRisk(returns, 5, 0.95, 500, 42, 0.01)).toEqual(a);
    expect(a.simulation.lower).toBeLessThan(a.simulation.upper);
    expect(a.conditionalLoss).toEqual({ conditioned: 2, observedLosses: 1, frequency: 0.5 });
    expect(a.oneBarHistoricalLoss.expectedShortfall).toBeGreaterThan(a.oneBarHistoricalLoss.var);
    expect(historicalLoss([0.01, 0.02, 0.03], 0.95)).toEqual({ var: 0, expectedShortfall: 0 });
  });

  it('aligns comparisons on exact shared timestamps without interpolating missing bars', () => {
    const left = [bar(1, 3, 1, 2), bar(2, 4, 2, 3), bar(3, 5, 3, 4)];
    const right = [bar(1, 6, 4, 5), bar(3, 8, 6, 7), bar(4, 9, 7, 8)];
    expect(alignCandles(left, right, 10)).toEqual([
      { timestamp: 1, left: 2, right: 5 }, { timestamp: 3, left: 4, right: 7 },
    ]);
  });

  it('only scores old analogues with completed outcome windows, and leaves future event outcomes empty', () => {
    const prices = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 2) * 4 + i / 40);
    const candles = prices.map((price, i) => bar(i + 1, price + 1, price - 1, price));
    const matches = matchHistoricalReturns(candles, 8, 5, 3);
    expect(matches).toHaveLength(3);
    expect(matches.every(match => match.outcomeBar <= 72)).toBe(true);
    const events = studyEvents(candles, [{ timestamp: 30, label: 'historic' }, { timestamp: 79, label: 'late' }], 2, 4);
    expect(events[0]).toMatchObject({ alignedBar: 30, status: 'ok' });
    expect(events[1]).toMatchObject({ status: 'insufficient-data', postReturn: null });
  });

  it.each([undefined, 239])('uses only training data to fit loss and variance parameters (split %s)', trainingSize => {
    const returns = Array.from({ length: 400 }, (_, i) =>
      (Math.floor(i / 20) % 2 ? 0.05 : 0.005) * Math.sin(i * 1.37));
    const holdoutShock = returns.map((value, index) => index < (trainingSize ?? 280) ? value : -0.025 + value);
    const loss = fitLossModels(returns, 3, 0.02, trainingSize)!;
    const shockedLoss = fitLossModels(holdoutShock, 3, 0.02, trainingSize)!;
    expect(loss.logistic).not.toBeNull();
    expect(loss.logistic?.coefficients).toEqual(shockedLoss.logistic?.coefficients);
    expect(loss.bayesian.posteriorMean).toEqual(shockedLoss.bayesian.posteriorMean);
    expect(loss.logistic!.brier).not.toBe(shockedLoss.logistic!.brier);
    const garch = fitGarch(returns, trainingSize)!;
    const shockedGarch = fitGarch(holdoutShock, trainingSize)!;
    expect([garch.alpha, garch.beta, garch.omega]).toEqual([shockedGarch.alpha, shockedGarch.beta, shockedGarch.omega]);
    expect(garch.alpha + garch.beta).toBeLessThan(1);
    const regimes = fitVolatilityRegimes(returns, trainingSize)!;
    const shockedRegimes = fitVolatilityRegimes(holdoutShock, trainingSize)!;
    expect([regimes.lowToHigh, regimes.highToLow, regimes.lowVolatility, regimes.highVolatility])
      .toEqual([shockedRegimes.lowToHigh, shockedRegimes.highToLow, shockedRegimes.lowVolatility, shockedRegimes.highVolatility]);
    expect(regimes.highVolatility).toBeGreaterThan(regimes.lowVolatility);
    expect(regimes.filteredHigh).toBeGreaterThanOrEqual(0);
    expect(regimes.filteredHigh).toBeLessThanOrEqual(1);
    expect(Number.isFinite(regimes.holdoutLogLikelihoodPerBar)).toBe(true);
  });
});
