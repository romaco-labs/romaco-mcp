# Closed-bar research studies

The candidate adds an optional `research` argument to `romaco_analyze_market`.
Pass the exact `datasetId` returned from `romaco_load_candles` and read
`structuredContent.data.research`. The legacy MarketSummary text stays the same.

```json
{ "datasetId": "<loaded dataset ID>", "research": { "kind": "structure", "priceTargets": [100, 120] } }
```

The structure study checks a trailing range for failed breakouts, confirms
swing-high volume divergences with two later bars, and reports peak-to-trough
drawdown and distance to explicit targets. Its mean-shift score is a
descriptive ranking. It carries no p-value because the scan tests overlapping
windows. A breakout must clear the requested excursion threshold before it can
qualify. All these calculations exclude bars unavailable at the dataset cutoff.

```json
{ "datasetId": "<loaded dataset ID>", "research": { "kind": "risk", "horizon": 10, "seed": 42 } }
```

The risk study resamples completed-bar returns independently. It reports an
empirical range of terminal outcomes, a bootstrap interval for the mean return
and the observed frequency of a loss at least as large as the selected
threshold after a preceding loss of that size. The observed frequency is
`null` if no conditioning event occurred.

Historical VaR uses a linearly interpolated one-bar lower return quantile.
Expected shortfall is the average of the worst one-bar tail mass with
fractional weighting at the boundary. Both return a nonnegative loss fraction.
The seed, simulation count, horizon and threshold are echoed in the response.
The independent resampling assumption does not model volatility clustering,
liquidity or transaction costs.

Every study carries dataset hash, information cutoff, completed-bar count,
timeframe and units. Use synthetic fixtures to check implementation behavior.
Claims about forecasting accuracy require out-of-sample validation on qualified
historical data.

## Comparisons, historical windows and events

- `comparison` takes an explicit `referenceDatasetId` at the same interval.
  Only shared timestamps enter its calculation. `mode: "prices"` compares
  return direction and correlation. `mode: "yield-percent"` expects yields in
  percentage points (for example, 5.25) and returns the spread in basis points.
  Use matching maturities and compatible series when comparing credit spreads.
- `history` matches earlier return shapes to a recent window. It excludes
  overlapping matches and any outcome that overlaps the recent window.
- `events` takes UTC Unix seconds and labels supplied by the host. It aligns to
  the first bar at or after an event and reports pre/post returns only when
  both windows are available. Overlapping events do not establish independent
  samples or a causal effect. Calendar and historical vintages come from the host.

## Experimental models and what-if scenarios

- `models` fits a beta-binomial baseline and L2 logistic model to a defined
  future loss event. Training outcomes finish before holdout outcomes begin.
  It reports Brier scores on the holdout and returns a null logistic result
  when the training classes are degenerate. [Calibration reference](https://scikit-learn.org/stable/modules/calibration.html)
- The same study fits a variance-targeted GARCH(1,1) by grid search and compares
  one-step variance deviance to a constant historical variance. [GARCH recursion](https://pages.stern.nyu.edu/~rengle/ARCHGARCH.pdf)
- Two zero-mean Gaussian volatility regimes use scaled forward/backward
  inference. The response includes convergence, transition probabilities,
  filtered regime probability, and a holdout likelihood against a single
  variance baseline. [Forward/backward reference](https://research.cs.queensu.ca/home/shatkay/879papers/RabinerHMMTutorial.pdf)
- `scenarios` applies explicit linear sensitivity assumptions supplied by the
  host. Each driver impact equals its shock times its sensitivity. It returns
  a conditional outcome rather than assigning probabilities to scenarios.

Historical sources, event timestamps, and driver sensitivity assumptions
must be supplied by the caller. The experimental models have synthetic
verification and an initial US market benchmark on a hash-pinned historical
dataset. Broader validation is needed before a forecasting or production claim.
See [historical validation](./validation/RESEARCH_HISTORY.md) for the measured
results and reproduction command.
