# @romaco/mcp

MCP server for [romaco-charts](https://www.npmjs.com/package/romaco-charts). Control your trading chart from Claude, Cursor, or any MCP-compatible AI agent.

```bash
npx @romaco/mcp
```

![romaco-mcp — an AI agent draws code-computed technical analysis on a live chart](docs/demo.gif)

---

## What's new in v0.1.0

- Node.js 22 or later. Pair with Charts 2.x for authenticated chart writes.
- All 27 tools expose structured output. Filter template discovery by category or search words.
- Analyze an exact dataset ID without switching other workflows' active dataset.
- Optional research studies use closed bars and preserve data provenance. The forecasting models remain experimental.

## Philosophy

Romaco MCP is **compression-first**. Tools return features and decisions, not raw OHLCV. Most default tool payloads stay under **2 KB**; `romaco_analyze_market` is the deliberate exception at **2.4–4.1 KB** across the eight recorded 400-bar fixtures. Large payloads such as snapshots, visible-candle arrays, and all-bar indicator series are **gated** behind `acknowledgeHighTokenCost: true`. Full raw chart-state export is disabled until an explicitly authorized host contract exists.

The rule: *code computes; the agent queries and interprets*. RSI, levels, and last
price come from structured tool output. This reduces unsupported numeric claims;
it cannot prevent an agent from misquoting evidence or reaching a wrong thesis.
Grounding data is not grounding the conclusion. Compression also preserves more
context than returning a large raw OHLCV dump by default.

### Cost table

| Tool | Default | Gated raw (with `acknowledgeHighTokenCost:true`) |
|---|---|---|
| `romaco_analyze_market` | 2.4–4.1 KB on recorded 400-bar fixtures | — |
| `romaco_thesis` | <2 KB computed bull/bear debate + verdict + setup | — |
| `romaco_find_levels` | <500 B | — |
| `romaco_detect_patterns` | <2 KB (trimmed hits) | full hits with anchor `points[]` |
| `romaco_setup_chart` | <5 KB (setup log + summary) | — |
| `romaco_load_candles` | <200 B ack | — |
| `romaco_calculate_position_size` | <1 KB | — |
| `romaco_list_templates` | ~4.5 KB static catalog | — |
| `romaco_list_panes` | <1 KB | — |
| `romaco_get_chart_context` | ~1 KB snapshot | disabled; returns `ACTION_DENIED` |
| `romaco_get_visible_candles` | <1 KB range summary | ~70 KB raw OHLCV |
| `romaco_get_indicator_values` | <500 B last/prev/delta/state | ~10 KB per-bar series |
| `romaco_capture_snapshot` | error (must ack) | 300–800 KB base64 image |
| `romaco_clear_drawings`, `romaco_open_paper_position` | <2 KB structured preview/challenge or receipt | — |
| Other `romaco_add_*`, `romaco_set_*`, `romaco_clear_*`, `romaco_go_to_*` | <1 KB structured result or ack | — |

## 30-second start

```bash
# 1. Install
npm install -g @romaco/mcp

# 2. Wire it into Claude Code (run from your project root)
cat > .mcp.json <<'EOF'
{ "mcpServers": { "romaco": { "command": "romaco-mcp" } } }
EOF
```

Then start Claude Code and prompt:

> Use `romaco_setup_chart` to analyze AAPL daily with the `trend_analysis` preset.

That's it. The MCP server fetches yfinance data (with disk cache + cookie/crumb handshake), runs full technical analysis, and returns a compressed MarketSummary. No API key required; the cache reduces repeated upstream requests, but Yahoo can still rate-limit traffic and the server reports that failure explicitly.

### Live chart control (optional)

Use Charts 2.x with MCP 0.1.0 for paired chart writes. [Chart bridge compatibility](./docs/CHART_BRIDGE_COMPATIBILITY.md) explains the required State V2 identity and the behavior of older hosts. Headless analysis only needs MCP.

```tsx
import { TradingTerminal, McpBridge, type TradingTerminalRef } from 'romaco-charts/react';
import { useRef } from 'react';

function App() {
  const ref = useRef<TradingTerminalRef | null>(null);
  const bridgeToken = getBridgeTokenFromRuntime();
  const identity = {
    chartId: 'primary', symbol: 'AAPL', resolution: '1d', datasetId: sharedDatasetId,
  };
  return (
    <>
      <TradingTerminal ref={ref} data={candles} symbol="AAPL" identity={identity} />
      <McpBridge chartId={identity.chartId} chartRef={ref} security={{ mode: 'paired', token: bridgeToken }} />
    </>
  );
}
```

`sharedDatasetId` must identify the same candle dataset on both sides. A matching
symbol/timeframe is insufficient. Paired V2 writes fail closed when any identity
field or `chartStateVersion:2` is missing. See [Chart bridge compatibility](./docs/CHART_BRIDGE_COMPATIBILITY.md).

### Data cache

Every successful `yfinance` fetch is cached to `~/.romaco/cache/` with per-timeframe TTL (1m→1min, 1h→1h, 1d→24h, …). A grid of N widgets requesting the same symbol triggers **one** upstream fetch. Wipe the cache anytime with `rm -rf ~/.romaco/cache`, or override the location with `ROMACO_CACHE_DIR=/tmp/cache`.

Dataset output separates `fetchedAt` (upstream fetch completion) from `servedAt` (this request) and `cacheHit`. TTL uses the original `fetchedAt`; old cache files without acquisition time are refetched. For `raw` input, `fetchedAt` means when MCP accepted the supplied candles, not when the external market published them. Legacy session snapshots may report `servedAt`/`cacheHit` as `null`.

Each dataset also carries `provenance` (version 1):

- `datasetHash`: `sha256:` of the source, symbol, timeframe and OHLCV values. Identical data gives the same hash.
- `asOf`: the information cut-off (`fetchedAt`); nothing after it is in the dataset.
- `lastBar`: the last bar's open time (`observedAt`), the latest time it can close (`availableAt`, bar open plus one interval), and `complete: false` when that time is after `asOf`, meaning the bar may still be forming.
- `coverage`: bar count, first and last bar open times, and bars with zero volume (Yahoo reports missing volume as zero).
- `priceAdjustment` is `splits` for `yfinance` (Yahoo chart prices are split-adjusted, not dividend-adjusted) and `unknown` for `raw`. `vintage` is `null`: neither source publishes data vintages, so later revisions cannot be identified.

`romaco_thesis`, `romaco_thesis_batch` and `romaco_detect_patterns` return `dataProvenance` (`datasetHash`, `asOf`) for the exact dataset each result was computed from. All `*At` provenance times are milliseconds since epoch, UTC.

### Missing data is reported, not filled in

- **No volume:** POC, VAH and VAL are `null` with `volume_status: "insufficient"` when fewer than half of the candles report a positive volume. Yahoo reports missing volume as 0, so FX pairs and some indices land here. Support and resistance still come from price.
- **Too few candles:** RSI needs 15 candles, ATR 15, Bollinger Bands 20 and MACD 38. Below that, the readings are `null` and their state is `insufficient_data`, instead of RSI 50 or ATR 0.
- **Thesis:** `romaco_thesis` stands aside below 38 candles, with a note that says why. It never uses a missing POC as a bullish or bearish factor, or as a stop or target.
- **Visible candles:** `romaco_get_visible_candles` reports `volume: null` when no visible candle has volume. `avg` is taken over the candles that report volume (`bars_with_volume`).

## What it does

Exposes 20+ MCP tools in two categories:

**Headless tools** — work without a browser, load data and run analysis server-side:
- `romaco_setup_chart` — one-command setup: load + preset + analyze (recommended first call)
- `romaco_load_candles` — fetch OHLCV from Yahoo Finance (free) or pass your own array
- `romaco_analyze_market` — full technical analysis: trend, S/R levels, RSI/MACD/divergences, volatility, patterns
- `romaco_thesis` — computed bull/bear debate → verdict (long/short/stand_aside) + uncalibrated evidence score + entry/stop/target setup; stands aside when R/R fails its geometry threshold
- `romaco_thesis_batch` — multi-symbol heuristic ranking; `score = R/R × confidence` for valid setups (otherwise zero), neither win probability nor expected return
- `romaco_find_levels` — support/resistance via K-means + Volume Profile (POC/VAH/VAL)
- `romaco_detect_patterns` — H&S, double top/bottom, triangles, flags
- `romaco_calculate_position_size` — pure-math risk-based position sizing with R/R + breakeven win-rate
- `romaco_list_templates` — catalog of drawing templates (trendline, fib, channels, …)

**Chart-bridge tools** — control a live Romaco chart in the browser:
- `romaco_add_indicator` — EMA, RSI, MACD, Bollinger, ATR, 29+ indicators
- `romaco_add_drawing` — agent-owned trendlines, Fibonacci, lines, channels, rectangles; omitted group defaults to `romaco-mcp/manual`
- `romaco_add_alert` — price alerts with direction (above/below/cross)
- `romaco_clear_alerts` — preview, approve, then remove exact alert IDs from one chart; never sends global clear
- `romaco_capture_snapshot` — PNG/JPEG base64 for vision LLMs
- `romaco_open_paper_position` — approval-gated simulated long/short with SL/TP and deterministic process-local idempotency
- `romaco_get_chart_context` — concise live chart state; raw chart export is disabled
- `romaco_get_visible_candles` — OHLCV in current viewport
- `romaco_set_zoom` / `romaco_reset_view` — zoom control
- `romaco_clear_drawings` — preview, approve, then remove only `romaco-mcp/*` groups; user drawings stay intact
- `romaco_list_panes` — enumerate main + subpanel panes (e.g. RSI subpanel id)
- `romaco_get_indicator_values` — read computed indicator series (by id or name)
- `romaco_go_to_timestamp` — scrub viewport to a given timestamp
- `romaco_annotate` — atomically draw one exact thesis after a scoped, one-time confirmation challenge

### Study the visible chart

A paired client can compute technical evidence on the candles in the current pane without sending the raw array to the language model or loading a second market dataset.

1. Call `romaco_get_visible_candles` with `{"study":"fibonacci"}`. Supported studies are `resistance`, `fibonacci`, `channel`, `head_shoulders` and `cup_handle`. Inspect `data.identity` and `data.study` for the source, observed time, first and last bar timestamps and units, method, evidence, drawing anchors and proposal ID. The last visible candle can still be forming. Empty drawings mean the detector found no qualifying geometry. A complete State V2 identity is required for an actionable proposal.
2. To inspect rendered pixels, request `romaco_capture_snapshot` with an acknowledged image cost. The host must explicitly permit snapshot reads. A vision-capable client receives PNG or JPEG content.
3. To apply a proposal, call `romaco_draw_pattern` with `{"viewport":{"study":"fibonacci","proposalId":"<returned proposalId>"}}`. The confirmation challenge performs zero writes. Ask the user, then pass the returned `viewport` object only after approval. The server reads the visible OHLCV again, checks the proposal fingerprint and sends one atomic replacement bound to the chart identity. The host checks its action policy. Compare the returned drawing IDs with the chart. If the visible candles or binding changed, obtain another preview.

For `head_shoulders` and `cup_handle`, `study.asOf` gives the timestamp of the last visible bar where the detector found a qualifying formation, in `study.timestampUnit`. Equality with `lastBarTimestamp` means it qualified on the final displayed bar. An earlier timestamp locates a historical formation inside the viewport. `observedAt` gives the wall-clock time of the preview. The pattern points and drawing anchors use observed candle prices. The cup path connects recorded lows between the rims. The approved drawing receipt preserves `asOf`, `lastBarTimestamp` and `timestampUnit` for these formations.

For a channel study, a qualifying structural channel appears in `study.pattern`. When the detector finds none, the study can fit closes by candle index and enclose the visible highs and lows. In that case `pattern` is null, `regression` reports the slope per bar and R², and `drawings` contains the envelope's three anchors. A flat, zero-width range produces no proposal.
4. For correlation across markets, load two identified datasets at the same interval and use `romaco_analyze_market` with `research: {kind:"comparison", referenceDatasetId, bars:120, mode:"prices"}`. This computes correlations of returns on aligned completed bars. The quote currency of a pair does not provide a second time series. Identify the exchange rate or broad dollar index used as the USD proxy.

Local browser hosts can import `computeVisibleStudy(study, candles)` from `@romaco/mcp/viewport`. This pure entry point reuses the MCP detectors and drawing mapper. Pass validated chronological OHLCV; point timestamps retain the input unit. Browser code owns its execution policy and must bind any approved proposal to the reviewed chart and candle window.

---

## Install

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "romaco": {
      "command": "npx",
      "args": ["-y", "@romaco/mcp"]
    }
  }
}
```

Restart Claude Desktop.

### Claude Code

```bash
claude mcp add romaco -- npx -y @romaco/mcp
```

Or add to your project's `.mcp.json`:

```json
{
  "mcpServers": {
    "romaco": {
      "command": "npx",
      "args": ["-y", "@romaco/mcp"]
    }
  }
}
```

### Cursor / other MCP clients

Any client that supports stdio MCP servers works. Point it at `npx @romaco/mcp`.

---

## Usage

### Headless analysis (no browser needed)

For concurrent workflows, load each dataset with `activate: false`, then pass the returned `datasetId` to `romaco_analyze_market`. The structured result includes the dataset descriptor and provenance. Calls without an ID keep using the active dataset. This contract is available in the development branch and requires a release that advertises it in `tools/list`.

```
Load 500 candles of AAPL 1h from yfinance, then analyze the market.
```

Claude will call:
1. `romaco_load_candles` → fetches from Yahoo Finance
2. `romaco_analyze_market` → returns a compressed MarketSummary (2.4–4.1 KB on the recorded 400-bar fixture suite)
3. `romaco_find_levels` → S/R zones, POC, VAH, VAL
4. Reasons over the features → tells you what it sees

### Live chart control (with browser)

Add `<McpBridge />` to your chart app:

```tsx
import { TradingTerminal, McpBridge } from 'romaco-charts/react';

function App() {
  const ref = useRef(null);
  const bridgeToken = getBridgeTokenFromRuntime();
  const identity = {
    chartId: 'primary', symbol: 'AAPL', resolution: '1h', datasetId: sharedDatasetId,
  };
  return (
    <>
      <TradingTerminal ref={ref} symbol="AAPL" datafeed={myDatafeed} identity={identity} />
      <McpBridge chartId={identity.chartId} chartRef={ref} security={{ mode: 'paired', token: bridgeToken }} />
    </>
  );
}
```

Then from Claude:
```
Add EMA 20 and RSI 14 to the chart, draw a Fibonacci from the last swing low to swing high,
and capture a snapshot so I can see it.
```

`romaco_annotate`, `romaco_clear_drawings`, `romaco_clear_alerts`,
`romaco_open_paper_position`, and viewport drawings from `romaco_draw_pattern`
need the user's approval.

- **Clients that support MCP form elicitation:** the server asks the user
  directly, showing the chart and the change. The write runs only if they accept.
  The approval token never leaves the server, so the model has nothing to approve
  with. Declining, closing the prompt, or not answering within two minutes changes
  nothing. The server trusts the client to put the question to a person: a client
  configured to accept prompts automatically removes this protection. Cancelling
  the call after accepting is best effort: the write may already be under way.
- **Other clients:** two-step confirmation. First call returns a scoped token
  and performs zero chart writes. Agent/client must send the token only after
  explicit user approval. Here the token proves completion of protocol; by
  itself it cannot prove human intent.

Either way MCP rejects missing, expired, wrong-scope, and replayed tokens, a
chart that changed in between fails closed, and approval never bypasses the
chart host's `actionPolicy`.

Drawing clear scope binds exact chart identity plus current Romaco-managed group
plan. It never sends global `clearDrawings`; each reserved `romaco-mcp/*` group
is replaced with empty desired state, leaving user and unrelated groups intact.

Alert clear scope binds exact chart identity plus current stable alert IDs. It
never sends global `clearAlerts`; each approved alert is removed by ID with host
identity policy. Alert-plan drift consumes the token and performs zero writes.

Paper positions are visual simulation only: no broker, real order, or money.
Caller supplies stable `idempotencyKey`. Same completed key/payload returns same
stored receipt without another chart write; changed payload gets
`IDEMPOTENCY_CONFLICT`. Ambiguous bridge failure marks key indeterminate and
blocks automatic retry until user inspects chart state, reconciles outcome, and
uses a new key with fresh approval. Journal is memory-only for MCP process;
restart/crash does not provide durable exactly-once execution.

---

## Evaluation status

`npm run eval:offline` validates 30 declared scenarios and currently executes 29
deterministic MCP conformance workflows; 1 remains explicitly `planned`
(`D01_gateway_fallback`, blocked on remote analysis egress). Reported
success rate uses executed runnable workflows as denominator and always reports
planned work plus concrete blockers separately. Runnable failures or missing runnable workflow/grader
implementations exit non-zero. `evidence-conformance` checks structured tool evidence; the
`claims` grader checks numeric claims in an agent-loop final answer. Approval through
client prompts is covered by contract tests only; no agent evaluation exercises it yet.

`npm run eval:live` runs the same server against a real model and spends API
credits; it is not part of CI. See `evals/README.md`.

---

## Data sources

| Source | Auth | Coverage |
|--------|------|----------|
| `yfinance` | None (default) | Stocks, ETFs, crypto, FX, indices — delayed data |
| `raw` | None | Pass your own OHLCV array inline |

**Bring your own key (BYOK)** — Coming in v1.1: Alpaca, Polygon.io, FMP.

---

## Configuration

| Option | Default | How to set |
|--------|---------|-----------|
| WebSocket port | `7399` | `--port 3200` or `ROMACO_MCP_PORT=3200` |
| `ROMACO_MCP_BRIDGE_AUTH` | `auto` | `auto`, `required`, or explicit `legacy` compatibility mode |
| `ROMACO_MCP_BRIDGE_TOKEN` | _(none)_ | Canonical base64url encoding of exactly 32 random bytes |
| `ROMACO_TOKEN` | _(empty)_ | Reserved. Does not authorize or trigger candle egress today. |
| `ROMACO_API_URL` | _(unused)_ | Reserved for a future explicitly authorized remote-adapter contract. |
| `ROMACO_MCP_ALLOWED_ORIGINS` | _(localhost + `https://romaco.io`)_ | Comma-separated exact HTTP(S) origins for `<McpBridge />` pages on other domains |
| `ROMACO_MCP_TELEMETRY` | _(off)_ | Set exactly `jsonl` for redacted local tool telemetry on stderr. Never sends telemetry over network. |

**Bridge security**: with a compatible Charts host, paired v2 mutually authenticates server and browser with
HMAC-SHA-256 before chart traffic. Token never crosses WebSocket. Generate one
once, configure MCP process, inject same value into `<McpBridge />` at runtime:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"

ROMACO_MCP_BRIDGE_AUTH=required \
ROMACO_MCP_BRIDGE_TOKEN="<generated-token>" \
ROMACO_MCP_ALLOWED_ORIGINS="https://myapp.com" \
npx @romaco/mcp
```

Never put token in source, public bundle, URL, logs, or browser storage. Use
in-memory input for current page lifetime. `auto` selects paired v2 with valid
token; no token keeps legacy v1 with warning. Malformed configured token
disables only chart bridge. `required` never falls back to v1.

Legacy compatibility is unauthenticated and is not secure by default. Production
deployments should use `required` plus paired `McpBridge`; enable legacy only as
an explicit migration step.

Listener binds `127.0.0.1`; exact origins add defense in depth. In paired mode,
localhost pages still need pairing token. Browser-to-server frames above 8 MiB
are rejected before JSON parsing, leaving more than 10x headroom over typical
documented chart snapshots. Frames are not encrypted. Never expose listener
remotely; use authenticated TLS gateway for non-loopback deployments.

```bash
# Custom port
npx @romaco/mcp --port 3200

# Or via env
ROMACO_MCP_PORT=3200 npx @romaco/mcp
```

Set the same port in `<McpBridge port={3200} />`.

---

## Local execution and remote egress

Current tools compute analysis locally in `src/compression`. Setting
`ROMACO_TOKEN` or `ROMACO_API_URL` does **not** authorize transmission of candles
to a remote analysis service. When a token is present, `romaco_thesis` returns a
structured `REMOTE_EGRESS_DISABLED` warning and uses the local artifact unless an
already validated gateway artifact was injected through an authorized host path.

A future remote adapter must add explicit authorization, validated boundary
schemas, transport security, trace propagation, and user-facing egress docs
before it can become callable. No automatic network fallback exists today.

---

## Example prompts

**Institutional analysis:**
> "Load TSLA 4h from yfinance, analyze the market, find key levels, detect any chart patterns, then draw the Fibonacci retracement of the last swing on the chart and add an alert at the 0.618 level."

**Conditional automation:**
> "Load AAPL 15m, run full analysis. If RSI shows bullish divergence and price is near a support level, open a paper long 100 shares with stop loss at the VAL of the Volume Profile."

**Pattern scanner:**
> "Load SPY 1d and detect patterns. For any head & shoulders found, tell me the target price and invalidation level."

---

## Requirements

- Node.js >= 22. Tested on Node 22 and 24.
- For chart reads: a `romaco-charts` host exposing `<McpBridge />`
- For chart writes in this candidate: authenticated protocol V2, full four-field identity, and
  `chartStateVersion:2`. Check the exact candidate tarballs before adopting the paired workflow.

---

## Links

- [romaco-charts npm](https://www.npmjs.com/package/romaco-charts)
- [Documentation](./docs/INSTALL.md)
- [romaco.io](https://www.romaco.io)
- [GitHub](https://github.com/romaco-labs/romaco-mcp)
