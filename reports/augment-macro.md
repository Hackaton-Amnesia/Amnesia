# Augment: FRED macroeconomic covariates

Script: `scripts/augment/macro.py` (run with `scripts/augment/local.sh env PYTHONPATH=scripts/augment uv run python scripts/augment/macro.py`).
Raw data: local ClickHouse `augment.fred` (series_id, date, value, lag_days).
Bench: `scripts/augment/common.py`, which is the shared bench: 9 state×category series, 8 rolling 28-day cutoffs, Timestral-123M, MASE/WQL.

## Data

| FRED id | What | Freq | Publication lag applied | Scope |
|---|---|---|---|---|
| CAUR / TXUR / WIUR | State unemployment rate | monthly | +50 d after obs date (released ~3rd week of M+1) | own state |
| GASREGW | US regular gasoline price | weekly (Mon) | +1 d | national |
| CPIUFDSL | CPI food | monthly | +45 d | national |
| UMCSENT | U. Michigan consumer sentiment | monthly | +30 d (final at end of M) | national |
| RSGCS | Grocery store retail sales | monthly | +45 d | national |

Processing: each obs is moved to `obs_date + lag` (the first day the value is public), then forward-filled to daily. YoY % change is computed on the native frequency (12 months, or 52 weeks for gas) before the shift. Each series gets its own state's unemployment plus the 4 national series. Full set = 5 levels + 5 YoY = 10 columns. Minimal set = gas + state UR levels.
Not used: TXNA (Texas payrolls), which FRED returned as an HTML error page. I dropped state payrolls so all three states get the same columns. State weekly gas prices do not exist on FRED for TX or WI. SNAP data is annual only.

## Results

| variant | MASE | WQL | dMASE | dWQL |
|---|---|---|---|---|
| baseline (no covariates) | 0.7434 | 0.0596 | +0.0% | +0.0% |
| (a) past: all macro, level+YoY (10 cols) | 0.7387 | 0.0591 | -0.6% | -0.9% |
| (b) past: gas + state UR (2 cols) | 0.7445 | 0.0595 | +0.1% | -0.2% |
| (c) known: all macro, flat carry-forward | 0.7476 | 0.0600 | +0.6% | +0.7% |
| (d) known: gas + state UR, flat carry-forward | 0.7528 | 0.0601 | +1.3% | +0.8% |

"Flat carry-forward" means that over each cutoff's 28-day horizon the covariate is held at its value on cutoff-1. So the known variants use no future information.

Per-series MASE / WQL:

| series | baseline | (a) past all | (b) past min | (c) known all | (d) known min |
|---|---|---|---|---|---|
| CA_FOODS | 0.810 / 0.0528 | **0.790 / 0.0511** | 0.801 / 0.0518 | 0.796 / 0.0525 | 0.808 / 0.0525 |
| CA_HOBBIES | 0.750 / 0.0546 | 0.760 / 0.0548 | 0.764 / 0.0551 | 0.767 / 0.0556 | 0.771 / 0.0559 |
| CA_HOUSEHOLD | 0.809 / 0.0446 | 0.804 / 0.0441 | 0.817 / 0.0447 | 0.815 / 0.0447 | 0.830 / 0.0451 |
| TX_FOODS | 0.720 / 0.0638 | **0.702 / 0.0621** | 0.716 / 0.0634 | 0.712 / 0.0636 | 0.719 / 0.0639 |
| TX_HOBBIES | 0.843 / 0.0669 | 0.862 / 0.0684 | 0.848 / 0.0672 | 0.867 / 0.0687 | 0.859 / 0.0680 |
| TX_HOUSEHOLD | 0.696 / 0.0459 | 0.691 / 0.0457 | 0.692 / 0.0458 | 0.714 / 0.0468 | 0.715 / 0.0468 |
| WI_FOODS | 0.571 / 0.0655 | 0.570 / 0.0653 | 0.576 / 0.0659 | 0.565 / 0.0656 | 0.570 / 0.0655 |
| WI_HOBBIES | 0.740 / 0.0740 | 0.731 / 0.0730 | 0.740 / 0.0740 | 0.756 / 0.0754 | 0.762 / 0.0758 |
| WI_HOUSEHOLD | 0.750 / 0.0682 | 0.739 / 0.0670 | 0.745 / 0.0675 | 0.735 / 0.0672 | 0.741 / 0.0674 |

## Observations

- Only variant (a) beats the baseline, and only by about 0.6–0.9%. 6 of 9 series improve. The clearest gains are FOODS in CA and TX (about -2.5% MASE). Food is the category where a CPI-food or grocery-sales signal could plausibly matter.
- HOBBIES gets worse in CA and TX in every variant. Discretionary categories do not pick up a usable macro signal at this horizon.
- The minimal set (gas + unemployment) is neutral as past covariates and harmful as known covariates. Gas price, the "obvious" Walmart driver, adds nothing on its own.
- Known-covariate variants (c, d) are worse than their past counterparts. Feeding a flat future seems to push the model to over-weight the covariate level.

## Verdict: drop (not a default)

The best gain (-0.6% MASE, -0.9% WQL) is small. It comes from 72 forecasts (9 series × 8 cutoffs) and the sign flips by category. It is within what I would expect from noise, or from the model using 10 extra smooth regressors as generic trend context. I did not run an ablation to show that a specific macro series causes it. It is not worth the extra pipeline (FRED fetch, lag table, revisions) as a default.

## Caveats

- Horizon mismatch: macro series move monthly and have 1–2 months of publication lag. Over a 28-day horizon they are essentially constant, so they can at best shift the level, not explain day-to-day variation. Their information is largely already in the sales history.
- Revisions: FRED serves today's vintage. Real-time values (ALFRED) would differ slightly, especially for retail sales and payrolls. The lag shift prevents seeing values early, but it does not undo later revisions. This makes the results slightly optimistic, if anything.
- Lags are typical release delays, not exact release dates.
- The test window (2015-05 → 2016-04) was a calm macro period: falling gas prices, slowly declining unemployment. Macro covariates might matter more over a period that includes a shock.

## Recipe, if someone wants to reuse variant (a)

`past_covariates` per series = [state UR, GASREGW, CPIUFDSL, UMCSENT, RSGCS] levels plus their YoY % (12-month, or 52-week for gas). Each obs is shifted by its lag (UR +50 d, CPI +45 d, RSGCS +45 d, UMCSENT +30 d, gas +1 d), then forward-filled to daily. Build with `daily()` and `build(d, NATIONAL, yoy=True)` in `scripts/augment/macro.py`.
