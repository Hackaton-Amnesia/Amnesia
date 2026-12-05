"""Prévision de plusieurs séries en un seul appel Timestral."""

from collections.abc import Iterator, Sequence

import numpy as np
import pandas as pd

from hack import db
from hack.forecast.calendar import known_covariates
from hack.forecast.model import size_of
from hack.forecast.stores import append_predictions, horizon_days_for
from hack.tracing import observe, trace_id

LEVELS_NEEDED = (0.1, 0.5, 0.9)
_GROUP_KEYS = ("series_id", "state_id", "store_id", "cat_id", "dept_id", "item_id")


def chunks(items: Sequence, size: int) -> Iterator[Sequence]:
    if size < 1:
        raise ValueError(f"batch_size doit être >= 1, reçu {size}")
    for start in range(0, len(items), size):
        yield items[start : start + size]


def _matrix(values: list[np.ndarray]) -> np.ndarray:
    length = max(len(v) for v in values)
    matrix = np.full((len(values), length), np.nan, dtype=np.float64)
    for i, series in enumerate(values):
        if len(series):
            matrix[i, length - len(series) :] = series
    return matrix


def _quantiles(forecast, horizon: int) -> tuple[np.ndarray, list[float]]:
    levels = [float(level) for level in forecast.quantile_levels]
    missing = [level for level in LEVELS_NEEDED if level not in levels]
    if missing:
        raise ValueError(f"quantiles manquants {missing}, le modèle a {levels}")
    q = np.asarray(forecast.quantiles, dtype=np.float64)
    if q.ndim == 4:  # (séries, variates, horizon, quantiles)
        q = q[:, 0]
    if q.ndim != 3 or q.shape[1] < horizon or q.shape[2] != len(levels):
        raise ValueError(f"forme des quantiles inattendue : {q.shape}")
    return q[:, :horizon], levels


def _future_index(last: pd.Timestamp, horizon: int, freq: str) -> pd.DatetimeIndex:
    return pd.date_range(last, periods=horizon + 1, freq=freq)[1:]


@observe(name="forecast.forecast_batch")
def forecast_batch(
    groups: list[dict],
    horizon: int,
    *,
    run_id: str,
    model,
    model_name: str,
    purpose: str,
    freq: str,
    prefixes: tuple[int, ...] = (),
    calendar=None,
) -> list[dict]:
    """Un appel Timestral pour `groups`. Écrit `forecasts`. Renvoie un résumé par série.

    Le contexte numérique est l'historique de ventes, float64, forme `(séries, temps)`,
    NaN = jour manquant. `known_covariates` ajoute les trois canaux calendrier sur
    le contexte et l'horizon. `prefixes` recopie les premiers pas sous un autre
    `forecast_id` : l'API groupe par longueur (28 ou 13).
    """
    if not groups:
        return []
    matrix = _matrix([np.asarray(g["value"], dtype=np.float64) for g in groups])
    known = known_covariates(groups, horizon, freq, calendar)
    predict = getattr(model, "forecast", model)
    forecast = predict(matrix, prediction_length=horizon, known_covariates=known)
    quantiles, levels = _quantiles(forecast, horizon)
    i10, i50, i90 = (levels.index(level) for level in LEVELS_NEEDED)
    made_at, tid = db.now(), trace_id()
    model_size = size_of(model_name)
    lengths = [horizon, *[p for p in prefixes if 0 < p < horizon]]
    rows: list[dict] = []
    store_rows: list[dict] = []
    summaries: list[dict] = []

    for i, group in enumerate(groups):
        ts = pd.to_datetime(pd.Series(group["ts"]), utc=True)
        future = _future_index(ts.iloc[-1], horizon, freq)
        median = quantiles[i, :, i50]
        q10 = quantiles[i, :, i10]
        q90 = quantiles[i, :, i90]
        context_end = ts.iloc[-1].to_pydatetime()
        context_length = int(np.isfinite(matrix[i]).sum())
        full_id = ""
        for length in lengths:
            forecast_id = db.new_id()
            if length == horizon:
                full_id = forecast_id
            horizon_days = horizon_days_for(freq, length)
            for step in range(length):
                point = {
                    "forecast_id": forecast_id,
                    "run_id": run_id,
                    "series_id": group["series_id"],
                    "made_at": made_at,
                    "model_name": model_name,
                    "model_size": model_size,
                    "context_end": context_end,
                    "context_length": context_length,
                    "step": step + 1,
                    "ts": future[step].to_pydatetime(),
                    "median": float(median[step]),
                    "quantile_levels": levels,
                    "quantiles": [float(v) for v in quantiles[i, step]],
                    "purpose": purpose,
                    "trace_id": tid,
                }
                rows.append(point)
                if purpose == "live":
                    store_rows.append(
                        {
                            "run_id": run_id,
                            "series_id": group["series_id"],
                            "item_id": group.get("item_id", ""),
                            "cat_id": group.get("cat_id", ""),
                            "dept_id": group.get("dept_id", ""),
                            "state_id": group.get("state_id", ""),
                            "store_id": group["store_id"],
                            "horizon_days": horizon_days,
                            "step": step + 1,
                            "ts": future[step].to_pydatetime(),
                            "median": float(median[step]),
                            "q10": float(q10[step]),
                            "q90": float(q90[step]),
                            "forecast_id": forecast_id,
                            "model_name": model_name,
                            "model_size": model_size,
                            "purpose": "live",
                            "predicted_at": made_at,
                            "updated_at": made_at,
                        }
                    )
        summaries.append(
            {
                **{key: group.get(key, "") for key in _GROUP_KEYS},
                "forecast_id": full_id,
                "median": median,
                "q90": q90,
                "quantiles": quantiles[i],
                "levels": levels,
                "q10_index": i10,
                "context_end": context_end,
            }
        )
    db.insert_rows("forecasts", rows)
    append_predictions(store_rows)
    return summaries
