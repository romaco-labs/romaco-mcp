# Parallel local analysis and chart annotation

The example uses the V2 candidate tool contracts over one local MCP client.
It exposes three roles that can run in separate agents or inside one application.

1. Use `Promise.all` over independent calls to `analyzeDataset`. Each job imports
   OHLCV with `activate: false` and gets a dataset hash and analysis ID.
2. Pass the selected finding to `reviewFinding`. The reviewer gets the exact
   stored artifact and its provenance. Supply an asynchronous decision callback.
3. Give `annotateReviewedFinding` to one publisher. Mount a paired V2 chart with
   the exact matching dataset identity. The local host must allow the exact
   annotation. Supply a confirmation callback that asks the user before apply.

For browser pairing, the host sets `chartId`, symbol, timeframe and `datasetId`
on the loaded chart. If the user changes that chart or switches datasets during
approval, the server rejects the write. The coordinator keeps the one-time
approval token private and receives the drawing receipt after apply.

The contract tests use synthetic OHLCV and a test chart host. Two analysts may
share the same MCP process while their reads remain isolated by dataset ID.
