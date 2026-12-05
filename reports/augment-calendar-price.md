# Augment: calendar + price/promo covariates for Timestral on M5

Bench: `scripts/augment/common.py` (9 state x category daily series, 8 rolling 28-day cutoffs from 2015-05-27, Timestral-123M, context 1000). All features are passed as `known_covariates` (defined over history + 28-day horizon). Features stored in local ClickHouse `augment.calendar_features` (one row per series x date, 2011-01-29 -> 2016-06-19, 21 feature columns).
Code: `scripts/augment/calendar_price.py` (variants (e*) listed in `scripts/augment/calendar_price_extra.json`, cached results in `scripts/augment/calendar_price_results.json`).

## Results

| variant | MASE | WQL | dMASE | dWQL |
|---|---|---|---|---|
| baseline (no covariates) | 0.7434 | 0.0596 | +0.0% | +0.0% |
| (a) SNAP only | 0.7211 | 0.0574 | -3.0% | -3.7% |
| (b) calendar set | 0.7145 | 0.0555 | -3.9% | -6.9% |
| (c) price/promo set | 0.7355 | 0.0590 | -1.1% | -1.0% |
| (d) all combined | 0.7123 | 0.0554 | -4.2% | -7.1% |
| (e1) SNAP+closed+fed_holiday | 0.6894 | 0.0532 | -7.3% | -10.8% |
| (e2) SNAP+event types+closed | 0.7263 | 0.0567 | -2.3% | -4.8% |
| (e3) SNAP+paydays | 0.7218 | 0.0576 | -2.9% | -3.3% |
| (e4) SNAP+major-event distances+closed | 0.7027 | 0.0544 | -5.5% | -8.7% |
| (e5) SNAP+closed+paydays+fed_holiday | 0.6964 | 0.0542 | -6.3% | -9.1% |
| (e6) SNAP+closed | 0.6987 | 0.0545 | -6.0% | -8.6% |
| (e7) SNAP+closed+fed_holiday+price | 0.6994 | 0.0543 | -5.9% | -8.9% |
| (e8) closed+fed_holiday (no SNAP) | 0.7132 | 0.0553 | -4.1% | -7.2% |

## Per-series MASE change vs baseline

| series | base MASE | (a) SNAP | (c) price | (e6) SNAP+closed | (e1) SNAP+closed+fed_holiday | (e8) closed+fed_holiday |
|---|---|---|---|---|---|---|
| CA_FOODS | 0.810 | -4.8% | -2.9% | -9.3% | -9.1% | -4.6% |
| CA_HOBBIES | 0.750 | -0.1% | +0.9% | -6.7% | -9.0% | -8.5% |
| CA_HOUSEHOLD | 0.809 | +0.1% | -1.6% | -1.8% | -2.2% | -2.5% |
| TX_FOODS | 0.720 | -8.1% | -2.6% | -12.6% | -11.9% | -5.4% |
| TX_HOBBIES | 0.843 | +0.7% | +1.5% | -0.8% | -2.9% | -2.3% |
| TX_HOUSEHOLD | 0.696 | -0.6% | -1.0% | -1.4% | -3.4% | -2.4% |
| WI_FOODS | 0.571 | -16.1% | -1.9% | -19.2% | -20.7% | -3.8% |
| WI_HOBBIES | 0.740 | -0.4% | -0.4% | -3.8% | -6.4% | -5.3% |
| WI_HOUSEHOLD | 0.750 | -1.4% | -1.9% | -2.1% | -3.5% | -2.1% |

WQL for (e1) improves on every series (-5.4% to -22.0%; FOODS -12 to -22%, HOBBIES -6 to -13%, HOUSEHOLD -5 to -7%).

## Notes

- **SNAP is a FOODS feature.** SNAP alone: FOODS -4.8% (CA), -8.1% (TX), -16.1% (WI) MASE; HOBBIES/HOUSEHOLD within +/-1.5% (noise). WI has the strongest effect, consistent with its SNAP days being clustered and the FOODS share of SNAP spend being high there. Per-state SNAP (not a shared flag) matters since SNAP calendars differ by state.
- **Store-closed (Dec 25) + federal holidays help all categories.** These are what lift HOBBIES/HOUSEHOLD (e8, no SNAP: -2 to -8.5%). Caveat: `closed` acts essentially in one of the 8 cutoffs (2015-12-23 window, which contains Christmas); its gain is real but concentrated. `fed_holiday` touches several windows (July 4, Labor Day, Thanksgiving, New Year, MLK, Presidents Day).
- **More features hurt.** The full calendar set (b, 18 cols) and everything (d, 21 cols) are worse than the 3-column (e1). Event-type flags (e2) and payday flags (e3, e5) add nothing or slightly degrade; major-event distance ramps (e4) are useful but dominated by the simpler fed_holiday flag.
- **Price/promo aggregated at state x category is weak.** (c) alone: -1.1% MASE; adding it to the winner (e7) degrades it (0.6894 -> 0.6994). Aggregated relative price / promo share moves very little (promo share 0.3-1.1% of items, rel. price within +/-5%), so the signal is washed out at this level. Price is likely useful only at item/store level.

## Verdict

Calendar features clearly help: the best minimal subset **(e1) SNAP + closed + fed_holiday** gives MASE 0.6894 (-7.3%) and WQL 0.0532 (-10.8%) vs baseline, improving all 9 series on both metrics. Price/promo at state x category level: not worth it (drop it). Keep the covariate set small; adding weaker flags dilutes the gain.

## Winning recipe (e1), per series `<STATE>_<CAT>`, daily, as `known_covariates`

1. `snap` = `hackathon.m5_calendar.snap_<STATE>` (0/1) for the series' own state.
2. `closed` = 1 if month = 12 and day = 25, else 0.
3. `fed_holiday` = 1 if date in `pandas.tseries.holiday.USFederalHolidayCalendar().holidays(2011-01-29, 2016-06-19)` (observed dates), else 0.

Columns in that order, float 0/1, index = daily date covering cutoff + 28 days. Ready-made in `augment.calendar_features` (columns `snap`, `closed`, `fed_holiday`, filter on `series`).
