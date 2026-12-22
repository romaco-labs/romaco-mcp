# US market historical validation

The daily Fama/French factors file identifies its source as the September
2026 CRSP vintage. The validation uses the market total return, computed
by adding RF back to Mkt-RF and converting percent to a fraction. The file
has 26,338 daily observations from 1926-07-01 to 2026-09-30. [Series definition](https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library/f-f_factors.html)

The historical windows were fixed before scoring. Each measures three
models trained only on observations before that window. The loss event
is a cumulative return of at most −2% over five trading observations.
Forward outcomes that cross the train/holdout boundary stay out of training.

| Training years | Holdout years | Holdout days | Logistic Brier gain | GARCH deviance gain | Regime log-likelihood gain |
| --- | --- | ---: | ---: | ---: | ---: |
| 1997–2006 | 2007–2009 | 756 | +0.006908 | +1.181674 | +0.409300 |
| 2008–2017 | 2018–2020 | 756 | +0.005405 | +0.770259 | +0.334982 |
| 2013–2022 | 2023–2025 | 752 | −0.000034 | +0.243316 | +0.090999 |

A positive gain is better. Scores use the beta-binomial baseline for
logistic loss and constant variance baselines for GARCH and the regime
model. Observation-weighted logistic Brier was 0.133127 versus 0.137220
for the baseline across 450 non-overlapping holdout outcomes. Both
volatility models improved their scores in all three periods. The regime
model converged in all three.

All three met this benchmark's predefined rule of pooled improvement
and improvement in at least two of three windows. Regimes also had to
converge in every window. This is an initial US market check using a
single revised source archive. It does not reconstruct point-in-time
editions, test other markets, price costs, or establish broad calibration.
The models retain their experimental maturity.

## Reproduce

Download **Fama/French 3 Factors [Daily] CSV** from the
[Dartmouth Data Library](https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/data_library.html).
The pinned archive SHA-256 is
`96c23b88e651cbfff3740a53f8225e59ee39893371e96385a1d8125ec2cd9c89`.
The underlying observations stay outside the repository and npm package.

```sh
npm run build
node scripts/validate-research-history.mjs /path/to/F-F_Research_Data_Factors_daily.csv \
  3f7910502dd6f188748210e5145d95642de1d8cff56c2cf0fa85985299610ff0
```

The runner checks the CSV hash before parsing or fitting. Keep the original
snapshot locally to reproduce this report after the provider updates its file.
