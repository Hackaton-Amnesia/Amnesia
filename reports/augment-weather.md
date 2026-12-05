# Augmentation: weather (Open-Meteo ERA5) for M5 state x category sales

Script: `scripts/augment/weather.py` (run: `scripts/augment/local.sh env PYTHONPATH=scripts/augment uv run python scripts/augment/weather.py`).
Raw data: local ClickHouse `augment.weather_daily` (11 cities x 1969 days, 2011-01-29 to 2016-06-19, ERA5 archive).
Bench: `scripts/augment/common.py` (Timestral-123M, 9 series, 8 rolling 28-day cutoffs, context 1000).

## Results

### weather (Open-Meteo ERA5)

| variant | MASE | WQL | dMASE | dWQL |
|---|---|---|---|---|
| baseline (no covariates) | 0.7434 | 0.0596 | +0.0% | +0.0% |
| (a) weather full, known (ERA5 hindsight) | 0.7288 | 0.0578 | -2.0% | -3.0% |
| (b) weather full, past | 0.7388 | 0.0590 | -0.6% | -1.1% |
| (c) temp_anom+precip, known | 0.7379 | 0.0590 | -0.7% | -1.0% |
| (d) temp_anom+precip, past | 0.7451 | 0.0596 | +0.2% | +0.0% |
| (e) PLACEBO full weather shifted 364d, known | 0.7490 | 0.0598 | +0.8% | +0.3% |

The placebo (e) is the same feature set shifted by 52 weeks. It keeps the seasonal and weekday structure but breaks the link to the actual day's weather. It comes out slightly *worse* than baseline. So the gain in (a) comes from the real daily weather, not from the extra seasonal input. The placebo also gives the noise band: single series move by up to about ±3% with no real signal.

### Per-series MASE (relative to baseline)

| series | base MASE | (a) | (b) | (c) | (d) | (e) placebo |
|---|---|---|---|---|---|---|
| CA_FOODS | 0.8103 | 0.7754 (-4.3%) | 0.7908 (-2.4%) | 0.7987 (-1.4%) | 0.8051 (-0.6%) | 0.7963 (-1.7%) |
| CA_HOBBIES | 0.7501 | 0.7401 (-1.3%) | 0.7504 (+0.0%) | 0.7531 (+0.4%) | 0.7522 (+0.3%) | 0.7666 (+2.2%) |
| CA_HOUSEHOLD | 0.8094 | 0.8128 (+0.4%) | 0.8011 (-1.0%) | 0.8135 (+0.5%) | 0.8155 (+0.7%) | 0.8237 (+1.8%) |
| TX_FOODS | 0.7197 | 0.6615 (-8.1%) | 0.7219 (+0.3%) | 0.6792 (-5.6%) | 0.7235 (+0.5%) | 0.7352 (+2.1%) |
| TX_HOBBIES | 0.8429 | 0.8361 (-0.8%) | 0.8347 (-1.0%) | 0.8485 (+0.7%) | 0.8502 (+0.9%) | 0.8675 (+2.9%) |
| TX_HOUSEHOLD | 0.6964 | 0.7023 (+0.9%) | 0.6971 (+0.1%) | 0.7024 (+0.9%) | 0.6971 (+0.1%) | 0.6956 (-0.1%) |
| WI_FOODS | 0.5711 | 0.5729 (+0.3%) | 0.5766 (+1.0%) | 0.5765 (+0.9%) | 0.5778 (+1.2%) | 0.5852 (+2.5%) |
| WI_HOBBIES | 0.7403 | 0.7319 (-1.1%) | 0.7346 (-0.8%) | 0.7347 (-0.8%) | 0.7379 (-0.3%) | 0.7361 (-0.6%) |
| WI_HOUSEHOLD | 0.7500 | 0.7258 (-3.2%) | 0.7424 (-1.0%) | 0.7342 (-2.1%) | 0.7464 (-0.5%) | 0.7346 (-2.1%) |

## Observations

- Most of the gain is in **TX_FOODS (-8.1%)**, then CA_FOODS (-4.3%) and WI_HOUSEHOLD (-3.2%, but the placebo also gets -2.1% there, so it is mostly noise). TX_FOODS is the only series where the gain is clearly larger than the placebo spread. It holds up with only temperature anomaly and precipitation (-5.6% in (c)). This fits with food shopping that gets moved or bunched around Texas storms, heavy rain and cold snaps.
- HOUSEHOLD in CA/TX and WI_FOODS do not benefit (+0.3 to +0.9%).
- Weather used as **past covariates** (b, d) has no meaningful effect (-0.6% / +0.2%). The value comes from knowing the weather *on the forecast days*.
- Results are the mean of 8 cutoffs x 9 series. A -2% aggregate gain is modest, and per-series differences below about 3% are within the placebo noise.

## Verdict: drop for the 28-day production bench; keep as a short-horizon candidate

- The only clear gain, (a) at -2.0% MASE and -3.0% WQL, needs **perfect-hindsight weather over the whole 28-day horizon**. ERA5 is a reanalysis of observed weather. In production, daily weather forecasts are only useful up to about 7-10 days ahead, and days 10-28 would be close to climatology. So the realistic gain on a 28-day horizon is a fraction of 2%, and probably within noise. That can be estimated by feeding climatology for days 8-28 of the horizon; not done here because of the time box.
- The realistic variants (past covariates) give nothing.
- Worth revisiting for short horizons (7 days) or a FOODS-only, Texas-focused model, using archived weather *forecasts* instead of ERA5.

## Caveats

- **ERA5 = hindsight**: known-covariate results are an upper bound (see above).
- Store locations are anonymized. The state weather is a population-weighted average of large metros, which is a rough stand-in (CA in particular covers very different climates).
- Climatology and extreme thresholds are computed on data before 2015-05-27 (the first cutoff), so they do not leak from the evaluation window. The covariate values themselves are observed weather.
- 8 cutoffs only, with no repeated seeds. The placebo is the only noise reference.
- Snow features are all zero or near zero for CA (snow_day is an all-zero column, kept so every state has the same set of columns).
- Bug fixed during the run: an earlier run produced bit-identical-to-baseline numbers because the weather frames ended up with no columns (a pandas alignment bug). If a covariate variant ever matches baseline exactly, check that the frames actually have columns.

## Covariate recipe (for the short-horizon follow-up)

Per state, take the population-weighted mean (metro population in millions) of daily Open-Meteo ERA5 values (`temperature_2m_max/min/mean, precipitation_sum, snowfall_sum`, local timezone) over:
CA: Los Angeles 13.3, San Francisco 4.7, San Diego 3.3, Sacramento 2.3. TX: Houston 6.7, Dallas 7.1, San Antonio 2.4, Austin 2.0. WI: Milwaukee 1.57, Madison 0.63, Green Bay 0.32.
Columns: `tmax, tmin, precip, snow, temp_anom` (tmean minus day-of-year climatology from data before 2015-05-27, 31-day circular smoothing), `heavy_rain` (precip >= 10 mm), `snow_day` (snow >= 1 cm), `heat` (tmax >= p95 of training data), `cold` (tmin <= p5). Pass as `known_covariates`, one frame per series using that series' state weather. Minimal version: `temp_anom, precip`.
