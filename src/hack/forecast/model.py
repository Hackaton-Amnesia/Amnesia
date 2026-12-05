"""Timestral wrapper. Rule 1: numbers come from Timestral only (baselines only to compare)."""

from functools import lru_cache

import numpy as np
import pandas as pd
from timestral import TimestralForecaster

from hack import db
from hack.config import settings
from hack.tracing import langfuse, observe, trace_id


@lru_cache(maxsize=4)
def load_model(model_name: str) -> TimestralForecaster:
    return TimestralForecaster.from_pretrained(model_name, device=settings.timestral_device)


def size_of(model_name: str) -> str:
    return model_name.rsplit("-", 1)[-1]


def to_numpy(x, dtype=np.float64) -> np.ndarray:
    """Timestral output -> numpy. With TIMESTRAL_DEVICE=cuda the tensors live on the GPU."""
    if hasattr(x, "detach"):
        x = x.detach().cpu().numpy()
    return np.asarray(x, dtype=dtype)


@observe(name="timestral.forecast")
def forecast_series(
    series_id: str,
    history: pd.DataFrame,
    horizon: int,
    *,
    run_id: str,
    model_name: str | None = None,
    purpose: str = "live",
    freq: str | None = None,
) -> pd.DataFrame:
    """Forecast `horizon` steps after history (cols ts, value). Writes every step to ClickHouse."""
    model_name = model_name or settings.timestral_model
    history = history.sort_values("ts")
    ts = pd.to_datetime(history["ts"], utc=True)
    freq = freq or pd.infer_freq(ts) or (ts.diff().median())
    future_ts = pd.date_range(ts.iloc[-1], periods=horizon + 1, freq=freq)[1:]

    fc = load_model(model_name).forecast(
        history["value"].to_numpy(dtype=np.float64, copy=True), prediction_length=horizon
    )
    q = to_numpy(fc.quantiles).reshape(-1, horizon, len(fc.quantile_levels))[0]  # (H, 21)
    med = to_numpy(fc.median).reshape(-1, horizon)[0]
    levels = [float(x) for x in fc.quantile_levels]

    made_at, tid = db.now(), trace_id()
    out = pd.DataFrame({"ts": future_ts, "median": med})
    for lvl in (0.1, 0.9):
        out[f"q{int(lvl * 100)}"] = q[:, levels.index(lvl)] if lvl in levels else np.nan
    out.attrs.update(quantiles=q, levels=levels, trace_id=tid)
    db.insert_rows(
        "forecasts",
        [
            {
                "forecast_id": db.new_id(),
                "run_id": run_id,
                "series_id": series_id,
                "made_at": made_at,
                "model_name": model_name,
                "model_size": size_of(model_name),
                "context_end": ts.iloc[-1].to_pydatetime(),
                "context_length": len(history),
                "step": i + 1,
                "ts": future_ts[i].to_pydatetime(),
                "median": float(med[i]),
                "quantile_levels": levels,
                "quantiles": [float(v) for v in q[i]],
                "purpose": purpose,
                "trace_id": tid,
            }
            for i in range(horizon)
        ],
    )

    langfuse.update_current_span(
        input={
            "series_id": series_id,
            "context_length": len(history),
            "horizon": horizon,
            "model": model_name,
            "context_end": str(ts.iloc[-1]),
        },
        output={"median_first": float(med[0]), "median_last": float(med[-1])},
        metadata={"purpose": purpose, "run_id": run_id},
    )
    return out
