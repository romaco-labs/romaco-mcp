import {
  detectFalseBreakouts, detectMeanShifts, detectVolumeDivergence, drawdown, runEmpiricalRisk, simpleReturns,
} from '../../compression/research.js';
import { alignCandles, matchHistoricalReturns, pearson, studyEvents } from '../../compression/researchSeries.js';
import { fitGarch, fitLossModels, fitVolatilityRegimes } from '../../compression/researchModels.js';
import type { DatasetRecord } from '../../domain/dataset/model.js';
import { barAvailableAt } from '../../domain/dataset/provenance.js';

export type ResearchStudyRequest =
  | { kind: 'structure'; bars: number; rangeLookback: number; confirmWithin: number; minimumExcursion: number; changeWindow: number; priceTargets: number[] }
  | { kind: 'risk'; bars: number; horizon: number; confidence: number; simulations: number; seed: number; lossThreshold: number }
  | { kind: 'comparison'; bars: number; referenceDatasetId: string; mode: 'prices' | 'yield-percent' }
  | { kind: 'history'; bars: number; window: number; horizon: number; limit: number }
  | { kind: 'events'; bars: number; events: { timestamp: number; label: string }[]; preBars: number; postBars: number }
  | { kind: 'models'; bars: number; horizon: number; lossThreshold: number }
  | { kind: 'scenarios'; bars: number; scenarios: { label: string; baseline: number; shocks: { driver: string; change: number; sensitivity: number }[] }[] };

export function researchStudy(dataset: DatasetRecord, request: ResearchStudyRequest, reference?: DatasetRecord) {
  const asOf = reference ? Math.min(dataset.provenance.asOf, reference.provenance.asOf) : dataset.provenance.asOf;
  const closedBars = (record: DatasetRecord) =>
    record.candles.filter(bar => barAvailableAt(bar.timestamp, record.timeframe) <= asOf);
  const candles = closedBars(dataset).slice(-request.bars);
  const provenance = {
    asOf,
    datasetHash: dataset.provenance.datasetHash,
    barCount: candles.length,
    timeframe: dataset.timeframe,
    returnUnit: 'fraction' as const,
  };
  const unavailable = (minimumBars: number, reason: string, status: 'insufficient-data' | 'unsupported-data' = 'insufficient-data') =>
    ({ status, provenance, minimumBars, reason });

  if (request.kind === 'scenarios') {
    return {
      status: 'ok' as const, kind: request.kind, method: 'user-defined-linear-shocks-v1' as const, provenance,
      parameters: request, data: { scenarios: request.scenarios.map(({ label, baseline, shocks }) => {
        const contributions = shocks.map(shock => ({ driver: shock.driver, impact: shock.change * shock.sensitivity }));
        return { label, baseline, contributions, conditionalReturn: baseline + contributions.reduce((sum, item) => sum + item.impact, 0) };
      }) },
    };
  }

  if (request.kind === 'comparison') {
    const minimumBars = 21;
    if (!reference || dataset.timeframe !== reference.timeframe) {
      return unavailable(minimumBars, 'Comparison requires two datasets at the same interval.', 'unsupported-data');
    }
    const aligned = alignCandles(candles, closedBars(reference), request.bars);
    if (aligned.length < minimumBars) return unavailable(minimumBars, 'Fewer than 21 overlapping completed bars.');
    const left = aligned.map(bar => bar.left);
    const right = aligned.map(bar => bar.right);
    const referenceProvenance = { datasetId: reference.datasetId, datasetHash: reference.provenance.datasetHash };
    const start = aligned[0];
    const end = aligned[aligned.length - 1];
    if (request.mode === 'yield-percent') {
      const firstSpread = (start.left - start.right) * 100;
      const lastSpread = (end.left - end.right) * 100;
      return {
        status: 'ok' as const, kind: request.kind, method: 'aligned-yield-spread-v1' as const,
        provenance, reference: referenceProvenance, parameters: request,
        data: {
          alignedBars: aligned.length, firstBar: start.timestamp, lastBar: end.timestamp,
          leftYieldPercent: end.left, rightYieldPercent: end.right,
          leftChangeBps: (end.left - start.left) * 100, rightChangeBps: (end.right - start.right) * 100,
          currentSpreadBps: lastSpread, spreadChangeBps: lastSpread - firstSpread,
        },
      };
    }
    if ([...left, ...right].some(close => close <= 0)) {
      return unavailable(minimumBars, 'Price comparisons require positive prices.', 'unsupported-data');
    }
    const leftReturn = end.left / start.left - 1;
    const rightReturn = end.right / start.right - 1;
    return {
      status: 'ok' as const, kind: request.kind, method: 'aligned-price-returns-v1' as const,
      provenance, reference: referenceProvenance, parameters: request,
      data: {
        alignedBars: aligned.length, firstBar: start.timestamp, lastBar: end.timestamp,
        leftReturn, rightReturn, returnGap: leftReturn - rightReturn,
        oppositeDirections: leftReturn * rightReturn < 0,
        correlation: pearson(simpleReturns(left), simpleReturns(right)),
      },
    };
  }

  const closes = candles.map(bar => bar.close);
  const minimumBars = request.kind === 'structure' ? Math.max(request.rangeLookback + 1, request.changeWindow * 2 + 1)
    : request.kind === 'history' ? request.window * 2 + request.horizon + 1
    : request.kind === 'events' ? request.preBars + request.postBars + 1
    : request.kind === 'models' ? Math.max(100, 60 * request.horizon + 20)
    : 21;
  if (closes.length < minimumBars || closes.some(close => close <= 0)) {
    return {
      status: 'insufficient-data' as const, provenance, minimumBars,
      reason: 'More completed bars with positive closing prices are required.',
    };
  }

  const returns = simpleReturns(closes);
  if (returns.some(value => !Number.isFinite(value) || value > 10_000)) {
    return {
      status: 'unsupported-data' as const, provenance, minimumBars,
      reason: 'The selected closes contain jumps outside the supported return range.',
    };
  }
  if (request.kind === 'history') {
    return {
      status: 'ok' as const, kind: request.kind, method: 'retrospective-return-shape-v1' as const, provenance,
      parameters: request, data: { matches: matchHistoricalReturns(candles, request.window, request.horizon, request.limit) },
    };
  }
  if (request.kind === 'events') {
    return {
      status: 'ok' as const, kind: request.kind, method: 'closed-event-windows-v1' as const, provenance,
      parameters: request, data: { events: studyEvents(candles, request.events, request.preBars, request.postBars) },
    };
  }
  if (request.kind === 'models') {
    const loss = fitLossModels(returns, request.horizon, request.lossThreshold);
    const garch = fitGarch(returns);
    const regimes = fitVolatilityRegimes(returns);
    if (!loss && !garch && !regimes) return unavailable(minimumBars, 'No model can be fitted to the available samples.');
    return {
      status: 'ok' as const, kind: request.kind, method: 'chronological-model-holdout-v1' as const, provenance,
      parameters: request, data: { loss, garch, regimes, maturity: 'experimental' as const },
    };
  }
  if (request.kind === 'structure') {
    const lastClose = closes[closes.length - 1];
    return {
      status: 'ok' as const, kind: request.kind, method: 'closed-ohlcv-structure-v1' as const, provenance,
      parameters: request,
      data: {
        falseBreakouts: detectFalseBreakouts(candles, request.rangeLookback, request.confirmWithin, request.minimumExcursion).slice(-50),
        volumeDivergences: detectVolumeDivergence(candles).slice(-50),
        zeroVolumeBars: candles.filter(bar => !bar.volume).length,
        drawdown: drawdown(closes),
        priceTargets: request.priceTargets.map(price => ({ price, fromLastClose: price / lastClose - 1 })),
        meanShiftCandidates: detectMeanShifts(returns, request.changeWindow).slice(-50).map(event => ({
          bar: candles[event.index + 1].timestamp,
          confirmedBar: candles[event.confirmedIndex + 1].timestamp,
          score: event.score, meanBefore: event.meanBefore, meanAfter: event.meanAfter,
        })),
      },
    };
  }
  return {
    status: 'ok' as const, kind: request.kind, method: 'empirical-iid-resampling-v1' as const, provenance,
    parameters: request,
    data: runEmpiricalRisk(returns, request.horizon, request.confidence, request.simulations, request.seed, request.lossThreshold),
  };
}
