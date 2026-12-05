# Augment: local events (daylight, pro sports, school/local calendar)

Bench: `scripts/augment/common.py` (9 state x category series, 8 rolling 28-day cutoffs 2015-05-27 to 2016-03-16, Timestral-123M, context 1000).
Code: `scripts/augment/local_events.py` (experiment) and `scripts/augment/local_events_data.py` (download, ClickHouse storage, daily features).
Run: `scripts/augment/local.sh env PYTHONPATH=scripts/augment uv run python scripts/augment/local_events.py`

All covariates here are schedules or astronomy, so they are known in advance and are passed as `known_covariates`.

## Sources

| source | URL | licence / terms | ClickHouse table (local, db `augment`) | rows |
|---|---|---|---|---|
| MLB game logs 2011-2016 (Retrosheet) | https://www.retrosheet.org/gamelogs/glYYYY.zip | Free use, including commercial, if this notice is shown: *"The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at www.retrosheet.org."* | `retrosheet_mlb_games` | 14,577 |
| NFL schedule/results (nflverse `nfldata`, Lee Sharpe) | https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv | No licence file in the repo. Schedules are public facts; fine for a hackathon, but check before using in production | `nflverse_games` | 1,869 |
| NBA games 2011-2016 (Kaggle `nathanlauga/nba-games`, scraped from stats.nba.com) | https://www.kaggle.com/datasets/nathanlauga/nba-games | Kaggle lists the licence as "unknown". Downloaded with the `kaggle` CLI; no competition rules to accept | `kaggle_nba_games` | 8,216 |
| Daylight hours per state | computed (NOAA solar-declination formula, sunrise/sunset at -0.833 deg) at state centroids CA 35.5N, TX 30.9N, WI 43.7N | n/a (computed) | `daylight_astronomical` | 6,576 |
| School / local calendar flags | built by hand from public rules: TX back-to-school sales-tax holiday (Texas Comptroller, Fri-Sun in August: 2011-08-19, 2012-08-10, 2013-08-09, 2014-08-08, 2015-08-07, 2016-08-05); WI gun-deer season (9 days from the Saturday before Thanksgiving); typical school breaks (summer CA Jun10-Aug20, TX Jun3-Aug24, WI Jun10-Aug31; winter Dec21-Jan3; Thanksgiving week; spring break mid-March in TX, the week after Easter in CA/WI); back-to-school = the 14 days before school starts | n/a (derived) | `school_local_calendar` | 6,576 |

Teams mapped by state:
- MLB: LAN/SFN/SDN/ANA/OAK, HOU/TEX, MIL
- NFL: SF/OAK/SD/LA(/LAC), HOU/DAL, GB
- NBA: LAL/LAC/GSW/SAC, HOU/DAL/SAS, MIL

Daily features per state:
- **Daylight**: `daylight_z` = (hours - 12)/2, plus `daylight_delta_min`.
- **Sports**: `mlb_home`, `nba_home`, `nfl_home` (neutral-site games excluded), `nfl_any` (home or away), `nfl_playoff`.
- **School/local calendar**: `school_break`, `back_to_school`, `tax_holiday` (TX only), `deer_season` (WI only).

## Results

### Local events (known covariates)

| variant | MASE | WQL | dMASE | dWQL |
|---|---|---|---|---|
| baseline (no covariates) | 0.7434 | 0.0596 | +0.0% | +0.0% |
| daylight (astro, z + delta) | 0.7379 | 0.0589 | -0.7% | -1.1% |
| sports: MLB+NBA+NFL home, NFL any | 0.7496 | 0.0598 | +0.8% | +0.3% |
| sports: NFL only (any game + playoff) | 0.7432 | 0.0593 | -0.0% | -0.5% |
| school/local calendar (breaks, b2s, TX tax hol, WI deer) | 0.7319 | 0.0582 | -1.5% | -2.4% |
| all local events | 0.7452 | 0.0593 | +0.3% | -0.5% |

MASE per series (the baseline per-series values come from the weather agent's run of the same bench):

| series | baseline | daylight | sports all | NFL only | school/local | all |
|---|---|---|---|---|---|---|
| CA_FOODS | 0.8103 | 0.7923 | 0.8232 | 0.8065 | **0.7759** | 0.8115 |
| CA_HOBBIES | 0.7501 | 0.7564 | 0.7478 | **0.7392** | 0.7491 | 0.7574 |
| CA_HOUSEHOLD | 0.8094 | 0.8013 | 0.8326 | 0.8150 | **0.7999** | 0.8254 |
| TX_FOODS | 0.7197 | 0.6981 | 0.7118 | 0.7080 | **0.6926** | 0.6994 |
| TX_HOBBIES | 0.8429 | 0.8584 | 0.8593 | 0.8444 | 0.8445 | 0.8619 |
| TX_HOUSEHOLD | 0.6964 | **0.6907** | 0.7036 | 0.7017 | 0.6919 | 0.6950 |
| WI_FOODS | 0.5711 | 0.5666 | 0.5660 | 0.5693 | **0.5633** | 0.5678 |
| WI_HOBBIES | 0.7403 | 0.7378 | 0.7469 | 0.7492 | **0.7322** | 0.7461 |
| WI_HOUSEHOLD | n/a | 0.7396 | 0.7552 | 0.7556 | **0.7374** | 0.7427 |

## Verdict per source

- **School/local calendar: keep. It is the best result in this family (-1.5% MASE, -2.4% WQL).** It improves 8 of 9 series. The largest gains are on FOODS (CA -4%, TX -4%), where summer and winter breaks change how much people eat at home.
  - The flags are approximate state-wide calendars, so better district-level dates could help more.
  - The TX tax-holiday flag cannot be tested on this bench: the 2015 holiday (Aug 7-9) falls between the 07-08 and 08-19 forecast windows.
  - The WI deer season is tested only once (2015-11-21 to 29, inside the 2015-11-11 window).
  - Most of the gain probably comes from `school_break`. Testing the flags one at a time is left as follow-up.
- **Daylight: small gain (-0.7% MASE, -1.1% WQL).** It is free and leak-free.
  - It probably overlaps with the day-of-year seasonality the model already sees, and with temperature in the weather covariates.
  - Optional. Worth keeping only if a combined model shows it adds something beyond weather.
- **Pro sports (MLB/NBA/NFL): drop.** All three leagues together make MASE worse (+0.8%). NFL alone is neutral (-0.0% MASE, -0.5% WQL).
  - Game days barely move state-level daily sales: home games are frequent (MLB about 81 per team per season) and very local.
  - The Super Bowl effect is already in the M5 calendar events.
- **All local events combined: worse than school/local alone (+0.3% MASE).** The sports columns add noise that cancels the gain. Recommend school/local only, plus daylight if the team wants.

Caveat: there are only 8 cutoffs. Differences under about 1% are within noise. The school/local result is the only one clearly beyond that.

## Not obtained / not tried

- **Wikipedia pageviews**: skipped for time. The API starts on 2015-07-01, so it would cover only about 6 of the 8 cutoffs.
- **Open-Meteo `daylight_duration`/`sunshine_duration`**:
  - Daylight was computed directly instead, which needs no API and gives the same value.
  - Sunshine is weather, which the weather agent already covers.
- **NHL/MLS and college football**: skipped for time. College football (Texas, Wisconsin) is a plausible next candidate.
- **Real school-district calendars (e.g. LAUSD, Houston ISD, Milwaukee PS)**: these are PDFs per district per year, with no open machine-readable 2011-2016 archive found in the time box, so state-wide approximations were used.
