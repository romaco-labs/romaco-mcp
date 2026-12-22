# Chart bridge compatibility

Headless analysis does not require `romaco-charts`. Live reads can use legacy
hosts. Every live write requires authenticated bridge protocol V2, complete
`chartId + symbol + timeframe + datasetId`, and `chartStateVersion:2`.

MCP 0.0.6 supported compatibility writes with Charts 1.0.3 and
1.0.4. MCP 0.1.0 requires Charts 2.x, pairing and full State V2 identity for writes.

Approval tokens are MCP-side capabilities. They never bypass host
`actionPolicy`; host authorization remains an independent second barrier.

## Atomic action contract

MCP sends one host action:

```json
{
  "action": "replaceAgentDrawingGroup",
  "groupId": "romaco-mcp/thesis",
  "idempotencyKey": "analysisId:chartId:viewport:thesis-v1",
  "drawings": [
    {
      "drawingType": "horizontalLine",
      "points": [{ "timestamp": 1700000000, "price": 150 }]
    }
  ]
}
```

Successful hosts return stable artifact identities:

```json
{
  "success": true,
  "data": {
    "drawingIds": ["drawing_1"]
  }
}
```

Host responsibilities:

- enforce host write policy before mutation;
- validate every drawing before changing state;
- replace only the agent-owned `groupId` as one transaction;
- preserve user-owned drawings and unrelated agent groups;
- make same-key/same-payload retries idempotent;
- reject same-key/different-payload conflicts;
- return drawing IDs in input order;
- persist/reconcile the atomic group using all four identity fields.

MCP verifies `chartId`, symbol, timeframe, and datasetId against fresh context before sending the action. It
records desired state only after host success. Transport failure, identity
mismatch, or host rejection produces an MCP error; MCP never degrades to a
remove-then-add sequence because that can leave half-applied state.

## Approved drawing clear

`romaco_clear_drawings` previews only desired-state groups in reserved
`romaco-mcp/*` namespace. After one-time approval, MCP sends
`replaceAgentDrawingGroup` with empty `drawings` for each approved group and
exact expected identity. It never sends global `clearDrawings`. Hosts must keep
reserved agent groups isolated from user drawings and reject identity drift.
`romaco_add_drawing` always records the same ownership boundary: omitted
`groupId` becomes `romaco-mcp/manual`, and non-reserved explicit groups fail
before chart access. Thus manual agent drawings remain attributable and clearable.

Multiple approved groups are separate atomic replacements. If later group
fails, MCP returns `PARTIAL_APPLY`, removes only successful groups from journal,
and requires fresh preview/approval for remainder.

## Paper position boundary

`romaco_open_paper_position` sends only `openPaperLong` or `openPaperShort` to
chart host after scoped one-time approval. These actions are simulation/UI
state, not broker routing. Host must enforce paper-only behavior and its normal
write policy.

Paper trading is off by default in Charts. The host turns it on with
`chart.enablePaperTrading()`; until then the chart rejects the position.

MCP binds caller `idempotencyKey` to exact chart identity and payload. Completed
same-key/same-payload retry returns stored receipt; changed payload fails closed.
Store is process-local and memory-only. It prevents duplicate successful calls
while process survives. Ambiguous failure makes key terminally indeterminate;
MCP denies automatic retry until manual chart reconciliation and fresh-key
approval. It cannot guarantee crash-safe exactly-once semantics. No claim of
durable trade execution exists.

## Approved alert clear

`romaco_clear_alerts` previews stable alert IDs for exact `chartId + symbol +
timeframe + datasetId`, then issues a one-time approval scoped to that immutable plan. After
approval, MCP sends one `removeAlert` action per approved ID with
`expectedIdentity`. It never sends global `clearAlerts`. Chart or alert-plan
drift fails before writes; partial apply reports successful and failed IDs and
requires fresh preview/approval for remaining alerts.

## MCP 0.1.0 client matrix

| Charts version | Headless MCP | Live chart | Pairing |
| --- | --- | --- | --- |
| No Charts installed | Supported | Requires a host | Not applicable |
| 1.0.2 or earlier | Supported | Legacy host reads only | Protocol v1 |
| Charts 1.0.3–1.0.4 | Supported in a separate MCP install | Legacy host reads only | Protocol v1 |
| Charts 2.x | Supported | Reads and authorized writes | Paired protocol V2 and `security` |

Use an authenticated paired host for production integrations. Until an exact paired combination is verified for your application, use headless analysis for production and reserve the loopback compatibility bridge for local evaluation.

## Compatibility behavior

| Capability | Host requirement | Older host behavior |
|---|---|---|
| Headless load/analysis/thesis | none | works |
| Concise chart context and pane reads | `<McpBridge />` identity/context support | explicit bridge error |
| Basic indicator/drawing/alert actions | paired V2 + full identity + capability 2 | fails closed |
| `romaco_annotate`, atomic pattern drawing | `replaceAgentDrawingGroup` + stable IDs | fails closed |
| Approved Romaco drawing clear | empty `replaceAgentDrawingGroup` + identity policy | fails closed; never global clear |
| Approved paper position | paper action + host `actionPolicy` | fails closed; no real trading fallback |

No package version is claimed here until the chart release containing the full
atomic contract is published and consumer-tested.

The optional peer range covers headless workflows and legacy reads. Live writes
depend on the runtime capabilities above. Verify the exact Charts and MCP
tarballs together before release.
