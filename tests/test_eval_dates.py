import importlib.util
import math
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "eval_dates", Path(__file__).resolve().parents[1] / "scripts" / "eval_dates.py"
)
ed = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ed)


def _row(sid, model, mase, mae, cov=0.8):
    return {"series_id": sid, "model_name": model, "mase": mase, "mae": mae, "coverage_80": cov}


ROWS = [
    _row("A", "timestral", 0.5, 10.0, 0.9),
    _row("A", "seasonal_naive", 1.0, 20.0, 0.0),
    _row("B", "timestral", 1.2, 30.0, 0.7),
    _row("B", "seasonal_naive", 1.0, 20.0, 0.0),
]


def test_gain_and_worse_count():
    t = ed.aggregate("2016-04-24", ROWS)
    assert t["series"] == 2
    assert t["mae_model"] == 40.0 and t["mae_naive"] == 40.0
    assert t["gain_pct"] == 0.0
    assert t["worse_than_naive"] == 1
    assert math.isclose(t["mase_model"], 0.85)
    assert math.isclose(t["coverage_80"], 0.8)


def test_positive_gain():
    t = ed.aggregate("d", ROWS[:2])
    assert math.isclose(t["gain_pct"], 50.0)
    assert t["worse_than_naive"] == 0


def test_empty_date():
    t = ed.aggregate("2016-01-24", [])
    assert t["series"] == 0 and math.isnan(t["gain_pct"])
    s = ed.summary([t, ed.aggregate("d", ROWS[:2])])
    assert s["dates"] == 1 and math.isclose(s["mean"], 50.0)
    assert "2016-01-24" in ed.render([t])
