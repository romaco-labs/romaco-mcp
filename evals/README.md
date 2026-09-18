# Offline evaluation contract

This directory contains deterministic MCP conformance workflows, not a claim that
all 30 scenarios execute an autonomous model today.

- `runnable`: workflow and every referenced deterministic grader execute locally.
- `planned`: scenario is specified but excluded from success-rate denominator.
- every planned task carries a concrete `plannedReason`; reports emit these as
  `plannedBlockers` so `--require-all` never hides missing product contracts.
- runnable failure or missing runnable implementation: non-zero exit.
- `evidence-conformance`: declared numeric evidence appears in structured tool
  output. It does not grade model prose.
- `claims`: numeric claims extracted from an agent-loop final answer and matched
  against structured tool evidence. Task-specific graders still verify meaning
  and financial geometry.
- offline agent trials use provider-neutral loop plus deterministic model doubles;
  they exercise real transcript/tool dispatch without claiming an external LLM run.

`npm run eval:offline` reports numerator, denominator, failed, harness error,
planned count, and blockers. Use
`node scripts/run-offline-evals.mjs --require-all` when planned scenarios must
also block the gate.
