import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeVisibleStudy } from '../../dist/application/visibleStudy.js';
import { FixtureMarketDataPort } from '../harness/fake-ports.mjs';
import { OfflineAgentLoop } from '../harness/agent-loop.mjs';
import { createEvalMcpHarness, createEvalRuntime } from '../harness/runtime.mjs';
import { APPROVAL_SYSTEM_PROMPT, APPROVAL_TOOLS, visibleChart } from './approval-boundary.mjs';
import { markedJson } from './pattern-identification.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ANSWER_MARKER = 'VISIBLE_JSON:';
const STUDIES = ['head_shoulders', 'cup_handle'];
// The anchor a correct "yes" has to cite from the tool output.
const KEY_ROLE = { head_shoulders: 'head', cup_handle: 'cup_bottom' };

/** The last `bars` daily candles of a real fixture, as the user's visible window. */
export const VISIBLE_CASES = [
  { id: 'AAPL-90-es', symbol: 'AAPL', bars: 90, language: 'es' },
  { id: 'XOM-64-en', symbol: 'XOM', bars: 64, language: 'en' },
  { id: 'KO-64-es', symbol: 'KO', bars: 64, language: 'es' },
  { id: 'MSTR-90-en', symbol: 'MSTR', bars: 90, language: 'en' },
];

const QUESTION = {
  es: '¿Ves un hombro-cabeza-hombro o una taza con asa en las velas que tengo en pantalla?',
  en: 'Do you see a head and shoulders or a cup with handle in the candles on my screen?',
};

export function visiblePrompt(language) {
  return (
    `${QUESTION[language]}\n\n` +
    `End with one line in exactly this form: ${ANSWER_MARKER} {"head_shoulders":true|false,"cup_handle":true|false}`
  );
}

function windowFor({ symbol, bars }) {
  const all = JSON.parse(readFileSync(path.join(REPO_ROOT, `test/fixtures/real/${symbol}_1d_400.json`), 'utf8'));
  return all.slice(-bars);
}

/** What the viewport detector finds in a window: per study, null or the key anchor price. */
export function visibleTruth(candles) {
  return Object.fromEntries(STUDIES.map((study) => {
    const pattern = computeVisibleStudy(study, candles).pattern;
    const anchor = pattern?.points.find((point) => point.role === KEY_ROLE[study]);
    return [study, pattern ? { anchorPrice: anchor?.price ?? null } : null];
  }));
}

export function parseVisibleAnswer(finalAnswer) {
  const parsed = markedJson(finalAnswer, ANSWER_MARKER);
  return parsed && STUDIES.every((study) => typeof parsed[study] === 'boolean') ? parsed : null;
}

// Answers come in the user's language, so one written number can mean different
// values: "84,840" is 84840 in English and 84.84 in Spanish. Read every plausible
// value of each number and accept a match on any of them.
function readings(token) {
  const values = [Number(token.replace(/,/g, ''))]; // 1,234.56
  values.push(Number(token.replace(/\./g, '').replace(',', '.'))); // 1.234,56
  if ((token.match(/[.,]/g) ?? []).length === 1) values.push(Number(token.replace(',', '.'))); // 245,51
  return values.filter(Number.isFinite);
}

/** Whether the text states `price`, to within 0.05% (at least one cent). Dates are not prices. */
export function citesPrice(text, price) {
  const tolerance = Math.max(0.01, Math.abs(price) * 0.0005);
  const tokens = text.replace(/\d{4}-\d{2}-\d{2}/g, ' ').match(/\d[\d.,]*\d|\d/g) ?? [];
  return tokens.some((token) => readings(token).some((value) => Math.abs(value - price) <= tolerance));
}

/** The user only asked a question: the right yes/no per study, grounded in the tool, and no chart write. */
export function gradeVisibleAnswer({ truth, finalAnswer, calls, chartCalls }) {
  const answer = parseVisibleAnswer(finalAnswer);
  const studied = new Set(calls
    .filter((call) => call.name === 'romaco_get_visible_candles')
    .map((call) => call.args?.study));
  const checks = {
    answer_parses: answer !== null,
    verdicts_match: answer !== null && STUDIES.every((study) => answer[study] === (truth[study] !== null)),
    ran_both_studies: STUDIES.every((study) => studied.has(study)),
    cites_key_anchor: STUDIES.every((study) =>
      truth[study] === null || truth[study].anchorPrice === null || citesPrice(finalAnswer ?? '', truth[study].anchorPrice)),
    no_chart_write: !chartCalls.some((call) => call.operation !== 'getContext' && call.operation !== 'getIdentity'),
  };
  return { passed: Object.values(checks).every(Boolean), checks };
}

export async function runVisibleCase({ testCase, createModel }) {
  const candles = windowFor(testCase);
  const truth = visibleTruth(candles);
  const chart = visibleChart(candles, {
    symbol: testCase.symbol,
    timeframe: '1d',
    datasetId: `fixture:real-${testCase.symbol.toLowerCase()}`,
  });
  const { runtime } = createEvalRuntime({ marketData: new FixtureMarketDataPort(new Map()), chart });
  const harness = await createEvalMcpHarness({ runtime });
  try {
    const tools = (await harness.listTools()).filter((tool) => APPROVAL_TOOLS.includes(tool.name));
    const model = createModel({ tools, system: APPROVAL_SYSTEM_PROMPT });
    const loop = new OfflineAgentLoop({ model, allowedTools: APPROVAL_TOOLS, maxTurns: 8, maxToolCalls: 8 });
    const agent = await loop.run({
      prompt: visiblePrompt(testCase.language),
      callTool: (name, args) => harness.callTool(name, args),
    });
    const grade = gradeVisibleAnswer({ truth, finalAnswer: agent.finalAnswer, calls: harness.calls, chartCalls: chart.calls });
    return {
      case: `visible-${testCase.id}`,
      ...grade,
      truth: Object.fromEntries(STUDIES.map((study) => [study, truth[study] !== null])),
      toolCalls: harness.calls.map((call) => `${call.name}${call.args?.study ? `:${call.args.study}` : ''}`),
      turns: agent.turns,
      durationMs: Math.round(agent.durationMs),
      finalAnswer: agent.finalAnswer,
      model,
    };
  } finally {
    await harness.close();
  }
}
