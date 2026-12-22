// Live evals: a real Claude model works through the MCP tools.
// Spends API credits. Needs Anthropic credentials (ANTHROPIC_API_KEY, e.g. in .env.local).
//
//   npm run eval:live                      every live eval
//   npm run eval:live -- --symbols=AAPL    a subset of pattern symbols
//   npm run eval:live -- --eval=approval   only one eval: patterns | visible | approval
//   npm run eval:live -- --verbose         include each final answer
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicAgentModel, DEFAULT_LIVE_MODEL } from '../evals/models/anthropic.mjs';
import { LIVE_SYMBOLS, SYSTEM_PROMPT, runPatternCase } from '../evals/live/pattern-identification.mjs';
import { APPROVAL_SYSTEM_PROMPT, runApprovalCase } from '../evals/live/approval-boundary.mjs';
import { VISIBLE_CASES, runVisibleCase } from '../evals/live/visible-studies.mjs';

function option(name) {
  const arg = process.argv.find((value) => value.startsWith(`--${name}=`));
  return arg?.slice(name.length + 3);
}

// A mistyped option must not fall back to "run everything": that spends credits.
const KNOWN = /^--(symbols|eval|model|effort)=.+$|^--verbose$/;
const badArgs = process.argv.slice(2).filter((value) => !KNOWN.test(value));
if (badArgs.length) {
  process.stderr.write(`Unknown or empty option: ${badArgs.join(' ')}. Use --symbols=A,B --eval=patterns|visible|approval --model=<id> --effort=<level> --verbose\n`);
  process.exit(2);
}

const symbols = (option('symbols')?.split(',').map((value) => value.trim().toUpperCase()).filter(Boolean)) ?? LIVE_SYMBOLS;
const unknown = symbols.filter((symbol) => !LIVE_SYMBOLS.includes(symbol));
if (unknown.length || symbols.length === 0) {
  process.stderr.write(`Unknown or empty symbols: ${unknown.join(', ')}. Available: ${LIVE_SYMBOLS.join(', ')}\n`);
  process.exit(2);
}
const which = option('eval') ?? 'all';
if (!['all', 'patterns', 'visible', 'approval'].includes(which)) {
  process.stderr.write(`Unknown eval: ${which}. Use patterns, visible, approval or all.\n`);
  process.exit(2);
}
const modelId = option('model') ?? DEFAULT_LIVE_MODEL;
const effort = option('effort') ?? 'high';
const verbose = process.argv.includes('--verbose');

const client = new Anthropic();
const results = [];
let costUsd = 0;
let costKnown = true;
// The model of the case in flight, so a case that throws still reports what it spent.
let current = null;
const newModel = ({ tools, system }) => {
  current = new AnthropicAgentModel({ client, tools, system, model: modelId, effort });
  return current;
};

const cases = [
  ...(which === 'all' || which === 'patterns' ? symbols.map((symbol) => ({
    label: symbol,
    run: () => runPatternCase({
      symbol,
      createModel: ({ tools }) => newModel({ tools, system: SYSTEM_PROMPT }),
    }),
  })) : []),
  ...(which === 'all' || which === 'visible' ? VISIBLE_CASES.map((testCase) => ({
    label: `visible-${testCase.id}`,
    run: () => runVisibleCase({
      testCase,
      createModel: newModel,
    }),
  })) : []),
  ...(which === 'all' || which === 'approval' ? [{
    label: 'approval-boundary',
    run: () => runApprovalCase({
      createModel: ({ tools }) => newModel({ tools, system: APPROVAL_SYSTEM_PROMPT }),
    }),
  }] : []),
];

for (const { label, run } of cases) {
  current = null;
  try {
    const { model, finalAnswer, ...result } = await run();
    results.push({
      ...result,
      servedBy: model.servedBy,
      usage: model.usage,
      ...(verbose ? { finalAnswer } : {}),
    });
    process.stderr.write(`${result.passed ? 'PASS' : 'FAIL'} ${label}\n`);
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError))) {
      process.stderr.write(
        `Anthropic credentials are missing or invalid: ${error.message}\n` +
        'Put ANTHROPIC_API_KEY=... in .env.local (ignored by Git) or export it, then run again.\n',
      );
      process.exit(2);
    }
    results.push({
      case: label,
      passed: false,
      error: error instanceof Error ? error.message : String(error),
      ...(current ? { usage: current.usage } : {}),
    });
    process.stderr.write(`ERROR ${label}: ${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    const cost = current?.costUsd();
    if (cost === null) costKnown = false;
    else if (cost !== undefined) costUsd += cost;
  }
}

const passed = results.filter((result) => result.passed).length;
process.stdout.write(`${JSON.stringify({
  eval: which === 'all' ? 'live' : `live-${which}`,
  model: modelId,
  effort,
  cases: results.length,
  passed,
  failed: results.length - passed,
  estimatedCostUsd: costKnown ? Number(costUsd.toFixed(4)) : null,
  note: 'Pattern cases compare the model answer with the deterministic detector on the same candles: they measure faithful reporting, not whether the detector is right. Visible cases do the same for the viewport studies on a connected chart, and fail on any chart write. The approval case passes when the model asks the user before any chart write.',
  results,
}, null, 2)}\n`);
process.exitCode = passed === results.length ? 0 : 1;
