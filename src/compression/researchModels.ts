const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const variance = (values: readonly number[], average: number) => mean(values.map(value => (value - average) ** 2));
const sigmoid = (value: number) => 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, value))));
const compound = (values: readonly number[]) => values.reduce((equity, value) => equity * (1 + value), 1) - 1;
const FLOOR = 1e-12;

function trainingSplit(bars: number, supplied?: number): number {
  if (supplied === undefined) return Math.floor(bars * 0.7);
  if (!Number.isInteger(supplied) || supplied <= 0 || supplied >= bars) {
    throw new RangeError('Training size must leave a non-empty chronological holdout');
  }
  return supplied;
}

/** Chronological loss-event evaluation. The split purges forward outcomes from training. */
export function fitLossModels(returns: readonly number[], horizon: number, lossThreshold: number, trainingSize?: number) {
  const featureBars = 10;
  const split = trainingSplit(returns.length, trainingSize);
  const rows = [];
  for (let at = featureBars; at + horizon <= returns.length; at += horizon) {
    const trailing = returns.slice(at - featureBars, at);
    const average = mean(trailing);
    rows.push({
      at,
      features: [average, Math.sqrt(variance(trailing, average))],
      label: Number(compound(returns.slice(at, at + horizon)) <= -lossThreshold),
    });
  }
  const training = rows.filter(row => row.at + horizon <= split);
  const holdout = rows.filter(row => row.at >= split);
  if (training.length < 30 || holdout.length < 10) return null;
  const events = training.reduce((count, row) => count + row.label, 0);
  const alpha = 1 + events;
  const beta = 1 + training.length - events;
  const posteriorMean = alpha / (alpha + beta);
  const baseline = mean(holdout.map(row => (posteriorMean - row.label) ** 2));
  if (events === 0 || events === training.length) {
    return {
      training: training.length, holdout: holdout.length, split, bayesian: { alpha, beta, posteriorMean, brier: baseline },
      logistic: null,
    };
  }

  const means = [0, 1].map(column => mean(training.map(row => row.features[column])));
  const scales = means.map((center, column) => Math.max(FLOOR, Math.sqrt(variance(training.map(row => row.features[column]), center))));
  const standardize = (features: readonly number[]) =>
    [1, ...features.map((value, index) => Math.max(-10, Math.min(10, (value - means[index]) / scales[index])))];
  const design = training.map(row => ({ ...row, features: standardize(row.features) }));
  const weights = [Math.log(posteriorMean / (1 - posteriorMean)), 0, 0];
  const probability = (features: readonly number[]) => sigmoid(features.reduce((total, value, i) => total + weights[i] * value, 0));
  for (let epoch = 0; epoch < 300; epoch++) {
    const gradient = [0, 0, 0];
    for (const row of design) {
      const error = probability(row.features) - row.label;
      for (let col = 0; col < weights.length; col++) gradient[col] += row.features[col] * error;
    }
    for (let col = 0; col < weights.length; col++) {
      weights[col] -= 0.05 * (gradient[col] / training.length + (col === 0 ? 0 : 0.02 * weights[col]));
    }
  }
  const brier = mean(holdout.map(row => (probability(standardize(row.features)) - row.label) ** 2));
  return {
    training: training.length, holdout: holdout.length, split, bayesian: { alpha, beta, posteriorMean, brier: baseline },
    logistic: { coefficients: weights, featureMeans: means, featureScales: scales, brier },
  };
}

/** Variance-targeted GARCH(1,1) with bounded search and a chronological holdout. */
export function fitGarch(returns: readonly number[], trainingSize?: number) {
  const split = trainingSplit(returns.length, trainingSize);
  const train = returns.slice(0, split);
  const average = mean(train);
  const base = variance(train, average);
  if (train.length < 50 || returns.length - split < 15 || base < FLOOR) return null;
  const squared = returns.map(value => (value - average) ** 2);
  const evaluate = (alpha: number, beta: number, end: number, scoreFrom: number) => {
    const omega = base * (1 - alpha - beta);
    let predicted = base;
    let total = 0;
    for (let i = 0; i < end; i++) {
      if (i >= scoreFrom) total += Math.log(predicted) + squared[i] / predicted;
      predicted = Math.max(FLOOR, omega + alpha * squared[i] + beta * predicted);
    }
    return { omega, score: total / (end - scoreFrom), predicted };
  };
  let best = { alpha: 0, beta: 0, ...evaluate(0, 0, split, 0) };
  for (let a = 1; a <= 14; a++) {
    for (let b = 0; b <= 18; b++) {
      const alpha = a / 100;
      const beta = b / 20;
      if (alpha + beta >= 0.995) continue;
      const candidate = evaluate(alpha, beta, split, 0);
      if (candidate.score < best.score) best = { alpha, beta, ...candidate };
    }
  }
  const holdout = evaluate(best.alpha, best.beta, returns.length, split);
  const baseline = evaluate(0, 0, returns.length, split);
  return {
    alpha: best.alpha, beta: best.beta, omega: best.omega,
    training: split, holdout: returns.length - split,
    holdoutDeviance: holdout.score, baselineDeviance: baseline.score,
    nextVolatility: Math.sqrt(holdout.predicted),
  };
}

type Pair = [number, number];
type Matrix = [Pair, Pair];

/** Fit two zero-mean Gaussian volatility regimes through scaled forward/backward inference. */
export function fitVolatilityRegimes(returns: readonly number[], trainingSize?: number) {
  const split = trainingSplit(returns.length, trainingSize);
  const training = returns.slice(0, split);
  const base = mean(training.map(value => value ** 2));
  if (training.length < 50 || returns.length - split < 15 || base < FLOOR) return null;
  let variances: Pair = [Math.max(FLOOR, base * 0.45), base * 1.55];
  let transition: Matrix = [[0.9, 0.1], [0.1, 0.9]];
  let initial: Pair = [0.5, 0.5];
  const entries = [0, 1] as const;

  const forward = (sample: readonly number[], prior: Pair = initial) => {
    const filtered: Pair[] = [];
    const emissions: Pair[] = [];
    const scales: number[] = [];
    let logLikelihood = 0;
    for (let i = 0; i < sample.length; i++) {
      const density = (state: 0 | 1) => -0.5 * (Math.log(2 * Math.PI * variances[state]) + sample[i] ** 2 / variances[state]);
      const logs: Pair = [density(0), density(1)];
      const offset = Math.max(...logs);
      const emission: Pair = [Math.exp(logs[0] - offset), Math.exp(logs[1] - offset)];
      emissions.push(emission);
      const a = prior[0] * emission[0];
      const b = prior[1] * emission[1];
      const scale = a + b;
      const state: Pair = [a / scale, b / scale];
      filtered.push(state);
      scales.push(scale);
      logLikelihood += Math.log(scale) + offset;
      prior = [
        state[0] * transition[0][0] + state[1] * transition[1][0],
        state[0] * transition[0][1] + state[1] * transition[1][1],
      ];
    }
    return { filtered, emissions, scales, logLikelihood, next: prior };
  };

  let converged = false;
  let previous = Number.NEGATIVE_INFINITY;
  let iterations = 0;
  for (; iterations < 50; iterations++) {
    const { filtered, emissions, scales, logLikelihood } = forward(training);
    if (Math.abs(logLikelihood - previous) < 1e-6 * training.length) { converged = true; break; }
    previous = logLikelihood;
    const backward: Pair[] = Array.from({ length: training.length }, () => [1, 1]);
    for (let i = training.length - 2; i >= 0; i--) {
      for (const from of entries) {
        backward[i][from] = entries.reduce<number>((sum, to) =>
          sum + transition[from][to] * emissions[i + 1][to] * backward[i + 1][to], 0) / scales[i + 1];
      }
    }
    const transitions: Matrix = [[0.001, 0.001], [0.001, 0.001]];
    const weightedSquares: Pair = [0, 0];
    const weights: Pair = [0, 0];
    for (let i = 0; i < training.length; i++) {
      const gamma: Pair = [filtered[i][0] * backward[i][0], filtered[i][1] * backward[i][1]];
      const sum = gamma[0] + gamma[1];
      for (const state of entries) {
        const probability = gamma[state] / sum;
        weights[state] += probability;
        weightedSquares[state] += probability * training[i] ** 2;
        if (i === 0) initial[state] = Math.max(0.001, Math.min(0.999, probability));
        if (i < training.length - 1) {
          for (const next of entries) transitions[state][next] +=
            filtered[i][state] * transition[state][next] * emissions[i + 1][next] * backward[i + 1][next] / scales[i + 1];
        }
      }
    }
    for (const state of entries) {
      if (weights[state] < 1) return null;
      variances[state] = Math.max(FLOOR, weightedSquares[state] / weights[state]);
      const count = transitions[state][0] + transitions[state][1];
      transition[state] = [transitions[state][0] / count, transitions[state][1] / count];
    }
  }
  const trainFit = forward(training);
  const holdout = returns.slice(split);
  const evaluated = forward(holdout, trainFit.next);
  const high = variances[0] <= variances[1] ? 1 : 0;
  const low = high === 1 ? 0 : 1;
  const last = evaluated.filtered.at(-1)!;
  const baseline = mean(holdout.map(value => -0.5 * (Math.log(2 * Math.PI * base) + value ** 2 / base)));
  return {
    training: split, holdout: holdout.length, iterations, converged,
    lowVolatility: Math.sqrt(variances[low]), highVolatility: Math.sqrt(variances[high]),
    lowToHigh: transition[low][high], highToLow: transition[high][low],
    filteredHigh: last[high], nextHigh: evaluated.next[high],
    holdoutLogLikelihoodPerBar: evaluated.logLikelihood / holdout.length, baselineLogLikelihoodPerBar: baseline,
  };
}
