# pro-volatility-scanner

A real-time volatility dashboard built on `romaco-charts`, wired live to
the `@romaco/mcp` **Pattern Engine v2** (30 geometric patterns — harmonic XABCD,
ATR-filtered double tops/bottoms, momentum gaps, rounding bottoms, channels,
wedges, cup & handle).

The watchlist is the wildest tape on the market — MSTR, TSLA, COIN, SMCI, MARA —
the regime where ATR-filtered detection earns its keep. Left-rail metrics
(ATR(14), ATR %, 20d annualized realized vol) are computed **client-side from the
same candles on screen** — the exact bars the analyst computes its thesis on.

## Operating-room treatment

When the MCP bridge reports `onProcessingChange(true)` — i.e. the agent is
injecting drawing layers — the chart goes "under the knife":

- candles blur + dim,
- a pulsing volatility-orange glow frame,
- a sweeping scanline,
- a `PATTERN ENGINE v2 — INJECTING LAYERS` chip.

It all fades back out when the burst settles (≥900ms showtime, 450ms quiet
window) so the finished scan is **revealed, not popped**.

## Run

```bash
# Requires Node.js 22 or newer.
# Install dependencies, then inject a verified State V2 chart tarball.
npm install
npm install --no-save /absolute/path/to/romaco-charts-1.0.0.tgz
VITE_ROMACO_DATASET_IDS='{"MSTR":"mstr-daily-v1","TSLA":"tsla-daily-v1"}' \
VITE_ROMACO_MCP_BRIDGE_TOKEN=<32-byte-base64url-token> \
npm run dev          # http://localhost:5174
```

No published `romaco-charts` version is claimed compatible until State V2 ships
and its tarball passes the cross-repo consumer gate. Use the exact datasetId map
passed into each MCP load/setup workflow; one ID must never be reused across
watchlist symbols. Symbol and timeframe alone do not authorize writes. Bridge
stays disconnected for symbols missing either identity or pairing token. Then
drive it from your MCP client:

```
romaco_thesis_batch  symbols=["MSTR","TSLA"]  timeframe=1d
romaco_setup_chart   symbol=MSTR  timeframe=1d  datasetId=mstr-daily-v1
romaco_draw_pattern  kind=...     # one per family: harmonic / gap / reversal
```

> ⚠ Not investment advice — educational purposes only.
