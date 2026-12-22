# ROMACO V2 candidate validation

Validated locally on 2026-11-17. These are candidate builds with the base
package metadata still present.

| Package | Code commit | SHA-256 of the tested archive |
| --- | --- | --- |
| Charts | `a676442` | `d940abae4040cc954277cbb6f36413a112ca214cd93148ddea0d867159acd8b0` |
| MCP | `68e11dd` | `442b6a6bcec3de6085a17432cf953f51285e4ef66e28ac833288770722000a36` |

Both archives were installed in a fresh consumer using React 19.3.1.
The consumer launched the installed MCP CLI over stdio, and the chart
in Chromium authenticated over the V2 WebSocket bridge. Each run listed 27 tools
with output schemas and found the two-anchor retracement through a
filtered catalog request. With synthetic OHLCV, declining the preview
left the chart empty. An approved annotation rendered five drawing IDs
which matched the receipt.

The paired consumer and all 755 MCP tests passed on Node 22.23.5 and
24.16.0. The offline evals passed 29 of 29 runnable tasks, including H06
for thesis claims, H07 for position sizing, and H10 for template discovery.
These three execute actual tool calls and grade transcripts using
deterministic model doubles. They are not external LLM quality scores.

D01 remains planned. It requires an authorized remote gateway with a
timeout and fallback contract. The local release path has no such egress.

See [historical research validation](./RESEARCH_HISTORY.md) for the
hash-pinned US market benchmark and its limitations.
