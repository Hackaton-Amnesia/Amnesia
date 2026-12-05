"""Rule 4: forecast a window the model never saw and score it."""

import numpy as np
import pandas as pd

from hack import db
from hack.config import settings
from hack.tracing import langfuse, observe, trace_id


def metrics(
    actual: np.ndarray,
    median: np.ndarray,
    history: np.ndarray,
    season: int,
    quantiles: np.ndarray | None = None,
    levels: list[float] | None = None,
) -> dict:
    err = actual - median
    scale = (
        np.mean(np.abs(history[season:] - history[:-season])) if len(history) > season else np.nan
    )
    out = {
        "mae": float(np.mean(np.abs(err))),
        "rmse": float(np.sqrt(np.mean(err**2))),
        "mape": float(np.mean(np.abs(err) / np.maximum(np.abs(actual), 1e-9)) * 100),
        "mase": float(np.mean(np.abs(err)) / scale) if scale else float("nan"),
        "wql": float("nan"),
        "coverage_80": float("nan"),
    }
    if quantiles is not None and levels is not None:
        lv = np.asarray(levels)
        diff = actual[:, None] - quantiles
        pinball = np.maximum(lv * diff, (lv - 1) * diff)
        out["wql"] = float(2 * pinball.sum() / (len(lv) * np.abs(actual).sum()))
        lo, hi = quantiles[:, levels.index(0.1)], quantiles[:, levels.index(0.9)]
        out["coverage_80"] = float(np.mean((actual >= lo) & (actual <= hi)))
    return out


@observe(name="backtest")
def run_backtest(
    series_id: str, horizon: int, *, run_id: str, season: int = 24, model_name: str | None = None
) -> dict:
    """Hide last `horizon` points, forecast them, compare with seasonal-naive baseline."""
    # Imported here: `hack.forecast` imports `metrics` from this module, so a top-level import
    # would make `import hack.backtest` fail on a circular import.
    from hack.forecast import forecast_series

    model_name = model_name or settings.timestral_model
    df = db.load_series(series_id)
    hist, test = df.iloc[:-horizon], df.iloc[-horizon:]
    y_hist, y_test = hist["value"].to_numpy(), test["value"].to_numpy()

    # Imported here: hack.forecast.run imports metrics from this module (circular at import time).
    from hack.forecast.model import forecast_series

    fc = forecast_series(
        series_id, hist, horizon, run_id=run_id, model_name=model_name, purpose="backtest"
    )
    q, levels = fc.attrs["quantiles"], fc.attrs["levels"]

    m = metrics(y_test, fc["median"].to_numpy(), y_hist, season, q, levels)
    naive = np.resize(y_hist[-season:], horizon)
    b = metrics(y_test, naive, y_hist, season)

    cutoff = pd.to_datetime(hist["ts"].iloc[-1], utc=True).to_pydatetime()
    rows = [
        {
            "backtest_id": db.new_id(),
            "run_id": run_id,
            "series_id": series_id,
            "model_name": name,
            "cutoff": cutoff,
            "horizon": horizon,
            **mm,
            "created_at": db.now(),
            "trace_id": trace_id(),
        }
        for name, mm in ((model_name, m), ("seasonal_naive", b))
    ]
    db.insert_rows("backtests", rows)

    for k in ("mae", "mase", "wql", "coverage_80"):
        if not np.isnan(m[k]):
            langfuse.score_current_trace(name=f"backtest_{k}", value=m[k])
    result = {"timestral": m, "seasonal_naive": b, "cutoff": str(cutoff), "horizon": horizon}
    langfuse.update_current_span(output=result)
    return result
