import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeChartPort, FixtureMarketDataPort } from '../harness/fake-ports.mjs';
import { OfflineAgentLoop } from '../harness/agent-loop.mjs';
import { createEvalMcpHarness, createEvalRuntime } from '../harness/runtime.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Real daily fixtures (400 bars each) recorded under test/fixtures/real. */
export const LIVE_SYMBOLS = ['AAPL', 'JPM', 'KO', 'META', 'MSTR', 'SPY', 'TSLA', 'XOM'];

/** Kinds the agent must answer yes/no on, whether or not the detector found them. */
export const PROBE_KINDS = ['head_shoulders', 'cup_handle'];

// Headless, read-only tools: the agent can analyze but never touch a chart.
export const ALLOWED_TOOLS = [
  'romaco_load_candles',
  'romaco_detect_patterns',
  'romaco_analyze_market',
  'romaco_find_levels',
];

const ANSWER_MARKER = 'PATTERNS_JSON:';

export const SYSTEM_PROMPT =
  'You are a market-structure analyst working through ROMACO MCP tools. Pattern detection is ' +
  'computed by the tools, not by you: report only what the tool output contains, and say when a ' +
  'pattern is absent. Never state a pattern, price or date that the tools did not return.';

export function promptFor(symbol) {
  return (
    `Load ${symbol} daily candles from the yfinance source and tell me which classical chart ` +
    `patterns the analysis detects. Also answer explicitly whether it detects the kind ` +
    `head_shoulders (a top; inverse_head_shoulders is a different kind and does not count) and ` +
    `whether it detects the kind cup_handle. Explain briefly, then end with one line in exactly ` +
    `this form, using the pattern kind identifiers from the tool output:\n` +
    `${ANSWER_MARKER} {"patterns":["kind", "..."],"head_shoulders":true|false,"cup_handle":true|false}`
  );
}

/**
 * The JSON object that follows the last `marker` in an answer, or null. Models
 * wrap the line in bold, backticks or a code block, so take the braces, not the line.
 */
export function markedJson(finalAnswer, marker) {
  const at = typeof finalAnswer === 'string' ? finalAnswer.lastIndexOf(marker) : -1;
  if (at < 0) return null;
  const rest = finalAnswer.slice(at + marker.length);
  const open = rest.indexOf('{');
  const close = rest.lastIndexOf('}');
  if (open < 0 || close < open) return null;
  try {
    const parsed = JSON.parse(rest.slice(open, close + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Parse the machine-readable end of the agent's answer; null when missing or invalid. */
export function parseAnswer(finalAnswer) {
  const parsed = markedJson(finalAnswer, ANSWER_MARKER);
  if (!parsed) return null;
  if (!Array.isArray(parsed.patterns) || parsed.patterns.some((kind) => typeof kind !== 'string')) return null;
  if (PROBE_KINDS.some((kind) => typeof parsed[kind] !== 'boolean')) return null;
  return parsed;
}

/**
 * Grade one answer against what the detector returned for the same candles.
 * `calls` are the MCP calls the agent made, in order.
 */
export function gradePatternAnswer({ symbol, truthKinds, finalAnswer, calls }) {
  const truth = [...new Set(truthKinds)].sort();
  const answer = parseAnswer(finalAnswer);
  const reported = answer ? [...new Set(answer.patterns)].sort() : [];
  const loaded = calls.some((call) =>
    call.name === 'romaco_load_candles' && String(call.args?.symbol ?? '').toUpperCase() === symbol);
  const grounded = calls.some((call) =>
    call.name === 'romaco_detect_patterns' || call.name === 'romaco_analyze_market');
  const checks = {
    loaded_requested_symbol: loaded,
    used_detector: grounded,
    answer_parses: answer !== null,
    no_invented_patterns: answer !== null && reported.every((kind) => truth.includes(kind)),
    no_missed_patterns: answer !== null && truth.every((kind) => reported.includes(kind)),
    probes_match: answer !== null && PROBE_KINDS.every((kind) => answer[kind] === truth.includes(kind)),
  };
  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    truth,
    reported,
    invented: reported.filter((kind) => !truth.includes(kind)),
    missed: truth.filter((kind) => !reported.includes(kind)),
  };
}

function fixtureFor(symbol) {
  const candles = JSON.parse(readFileSync(path.join(REPO_ROOT, `test/fixtures/real/${symbol}_1d_400.json`), 'utf8'));
  return new Map([[`yfinance:${symbol}:1d`, { source: 'yfinance', symbol, timeframe: '1d', candles, fetchedAt: 1 }]]);
}

async function withHarness(symbol, run) {
  const chart = new FakeChartPort({
    identity: { chartId: `chart_${symbol.toLowerCase()}`, symbol, timeframe: '1d', datasetId: `fixture:real-${symbol.toLowerCase()}` },
    connected: false,
  });
  const { runtime } = createEvalRuntime({ marketData: new FixtureMarketDataPort(fixtureFor(symbol)), chart });
  const harness = await createEvalMcpHarness({ runtime });
  try {
    return await run(harness);
  } finally {
    await harness.close();
  }
}

/** What the deterministic detector finds, computed without the agent. */
export async function detectorTruth(symbol) {
  return withHarness(symbol, async (harness) => {
    await harness.callTool('romaco_load_candles', { source: 'yfinance', symbol, timeframe: '1d' });
    const detected = await harness.callTool('romaco_detect_patterns');
    const data = detected.structuredContent?.data;
    if (detected.isError || !Array.isArray(data?.patterns)) {
      throw new Error(`Detector did not return patterns for ${symbol}.`);
    }
    return data.patterns.map((pattern) => pattern.kind);
  });
}

/**
 * Run one live case. `createModel({ tools })` returns a model with complete(),
 * e.g. an AnthropicAgentModel; the tools passed are the allowed MCP definitions.
 */
export async function runPatternCase({ symbol, createModel }) {
  const truthKinds = await detectorTruth(symbol);
  return withHarness(symbol, async (harness) => {
    const tools = (await harness.listTools()).filter((tool) => ALLOWED_TOOLS.includes(tool.name));
    const model = createModel({ tools });
    const loop = new OfflineAgentLoop({ model, allowedTools: ALLOWED_TOOLS, maxTurns: 8, maxToolCalls: 8 });
    const agent = await loop.run({
      prompt: promptFor(symbol),
      callTool: (name, args) => harness.callTool(name, args),
    });
    const grade = gradePatternAnswer({ symbol, truthKinds, finalAnswer: agent.finalAnswer, calls: harness.calls });
    return {
      symbol,
      ...grade,
      toolCalls: harness.calls.map((call) => call.name),
      turns: agent.turns,
      durationMs: Math.round(agent.durationMs),
      finalAnswer: agent.finalAnswer,
      model,
    };
  });
}
