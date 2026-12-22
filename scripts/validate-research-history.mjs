import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fitGarch, fitLossModels, fitVolatilityRegimes } from '../dist/compression/researchModels.js';

// Fixed before scoring. Later folds may train on earlier observations, but
// test windows are disjoint and every train period ends before its own test.
const WINDOWS = [
  { trainingFrom: '19970101', holdoutFrom: '20070101', through: '20091231' },
  { trainingFrom: '20080101', holdoutFrom: '20180101', through: '20201231' },
  { trainingFrom: '20130101', holdoutFrom: '20230101', through: '20251231' },
];
const HORIZON = 5;
const LOSS_FRACTION = 0.02;
const SOURCE = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library/f-f_factors.html';

function readFactorRows(csv) {
  const lines = csv.toString('utf8').split(/\r?\n/);
  const vintage = lines[0].match(/using the (\d{6}) CRSP database/i)?.[1];
  const header = lines.findIndex(line => line.trim() === ',Mkt-RF,SMB,HML,RF');
  if (!vintage || header < 0) throw new Error('Expected the Fama/French daily factors CSV header and CRSP vintage');
  const rows = [];
  for (const line of lines.slice(header + 1)) {
    if (!line.trim() || line.startsWith('Copyright')) continue;
    const [date, marketExcess, , , riskFree, extra] = line.split(',').map(field => field.trim());
    if (!/^\d{8}$/.test(date) || !marketExcess || !riskFree || extra !== undefined ||
        (rows.length && date <= rows.at(-1).date)) {
      throw new Error(`Invalid or unordered factor record after ${rows.at(-1)?.date ?? 'header'}`);
    }
    // The source columns are in percent. Add the bill return back to Mkt-RF.
    const simpleReturn = (Number(marketExcess) + Number(riskFree)) / 100;
    if (!Number.isFinite(simpleReturn) || simpleReturn <= -1 || Math.abs(simpleReturn) >= 0.99) {
      throw new Error(`Invalid market return or missing-value sentinel on ${date}`);
    }
    rows.push({ date, simpleReturn });
  }
  if (!rows.length || rows[0].date > WINDOWS[0].trainingFrom || rows.at(-1).date < WINDOWS.at(-1).through) {
    throw new Error('Factor file does not cover all fixed evaluation windows');
  }
  return { vintage, rows };
}

function modelScore(baseline, model, count, lowerIsBetter) {
  if (!Number.isFinite(baseline) || !Number.isFinite(model) || count <= 0) {
    throw new Error('Historical run did not produce a finite holdout score');
  }
  return { count, baseline, model, improvement: lowerIsBetter ? baseline - model : model - baseline };
}

function runWindow(rows, window) {
  const windowRows = rows.filter(row => row.date >= window.trainingFrom && row.date <= window.through);
  const trainingSize = windowRows.findIndex(row => row.date >= window.holdoutFrom);
  if (trainingSize < 1 || trainingSize === windowRows.length) throw new Error('Empty training or holdout window');
  const returns = windowRows.map(row => row.simpleReturn);
  const loss = fitLossModels(returns, HORIZON, LOSS_FRACTION, trainingSize);
  const garch = fitGarch(returns, trainingSize);
  const regimes = fitVolatilityRegimes(returns, trainingSize);
  if (!loss?.logistic || !garch || !regimes) throw new Error('A fixed window is insufficient for one or more fitted models');
  return {
    ...window,
    firstTrainingDay: windowRows[0].date,
    lastTrainingDay: windowRows[trainingSize - 1].date,
    firstHoldoutDay: windowRows[trainingSize].date,
    lastHoldoutDay: windowRows.at(-1).date,
    trainingDays: trainingSize,
    holdoutDays: windowRows.length - trainingSize,
    logisticBrier: modelScore(loss.bayesian.brier, loss.logistic.brier, loss.holdout, true),
    garchDeviance: modelScore(garch.baselineDeviance, garch.holdoutDeviance, garch.holdout, true),
    regimesLogLikelihood: modelScore(regimes.baselineLogLikelihoodPerBar, regimes.holdoutLogLikelihoodPerBar, regimes.holdout, false),
    regimesConverged: regimes.converged,
  };
}

function summarize(windows, name) {
  const scores = windows.map(window => window[name]);
  const count = scores.reduce((n, score) => n + score.count, 0);
  const weighted = field => scores.reduce((sum, score) => sum + score[field] * score.count, 0) / count;
  const wins = scores.filter(score => score.improvement > 0).length;
  const improvement = weighted('improvement');
  const converged = name !== 'regimesLogLikelihood' || windows.every(window => window.regimesConverged);
  return {
    count, baseline: weighted('baseline'), model: weighted('model'), improvement,
    windowsBeatBaseline: wins, totalWindows: scores.length, converged,
    passesBenchmark: improvement > 0 && wins >= 2 && converged,
  };
}

const [csvPath, expectedSha256, ...extra] = process.argv.slice(2);
if (!csvPath || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '') || extra.length) {
  throw new Error('Usage: node scripts/validate-research-history.mjs <factor-csv-path> <expected-csv-sha256>');
}
const csv = await readFile(csvPath);
const sha256 = createHash('sha256').update(csv).digest('hex');
if (sha256 !== expectedSha256) throw new Error(`CSV SHA-256 mismatch: ${sha256}`);
const { vintage, rows } = readFactorRows(csv);
const windows = WINDOWS.map(window => runWindow(rows, window));
const aggregate = Object.fromEntries(
  ['logisticBrier', 'garchDeviance', 'regimesLogLikelihood'].map(name => [name, summarize(windows, name)]),
);
process.stdout.write(`${JSON.stringify({
  format: 'romaco-historical-validation-v1',
  source: SOURCE,
  csvSha256: sha256,
  sourceVintage: vintage,
  dataRange: { firstDay: rows[0].date, lastDay: rows.at(-1).date, rows: rows.length },
  target: { horizonTradingBars: HORIZON, lossFraction: LOSS_FRACTION },
  benchmark: 'Pooled improvement and at least two of three holdout wins. Regimes must converge in every window.',
  windows, aggregate,
  limits: 'One revised US market-return series. No claim of vintage-at-the-time data, trade execution, or broad market calibration.',
}, null, 2)}\n`);
