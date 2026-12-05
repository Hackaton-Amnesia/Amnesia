"""Niveau de service explicite sur les commandes (issue #20). Sans base, sans réseau, sans Mistral."""

import json
import os

os.environ.setdefault("LANGFUSE_TRACING_ENABLED", "false")

import pytest

from hack.agents import tools

RUN = "run-sl"
FID = "00000000-0000-0000-0000-00000000005a"
LEVELS = [0.1, 0.5, 0.9, 0.95, 0.99]
DAILY = [0.0, 10.0, 20.0, 30.0, 50.0]  # mêmes quantiles chaque jour


def _need(**kw):
    need = {
        "run_id": RUN,
        "store_id": "TX_2",
        "item_id": "FOODS_3_090",
        "series_id": "FOODS_3_090_TX_2",
        "cat_id": "FOODS",
        "horizon_days": 28,
        "on_hand": 100.0,
        "gap_median": -180.0,
        "gap_q90": -460.0,
        "reliability": "reliable",
        "forecast_id": FID,
    }
    return need | kw


def _rows(n=28, fid=FID):
    return [
        {
            "forecast_id": fid,
            "run_id": RUN,
            "series_id": "FOODS_3_090_TX_2",
            "step": s,
            "median": 10.0,
            "quantile_levels": LEVELS,
            "quantiles": DAILY,
            "purpose": "live",
        }
        for s in range(1, n + 1)
    ]


@pytest.fixture()
def store(monkeypatch):
    from hack import db

    tables = {"forecasts": _rows(), "actions": []}

    def query_rows(table, **where):
        return [r for r in tables.get(table, []) if all(r.get(k) == v for k, v in where.items())]

    monkeypatch.setattr(tools, "query_rows", query_rows)
    monkeypatch.setattr(db, "insert_rows", lambda t, rows: tables.setdefault(t, []).extend(rows))
    return tables


def _payload(store):
    return json.loads(store["actions"][-1]["payload"])


# --- interpolation ---------------------------------------------------------------------------


def test_quantile_exact_level():
    assert tools.quantile_at(LEVELS, DAILY, 0.9) == 20.0


def test_quantile_between_levels():
    assert tools.quantile_at(LEVELS, DAILY, 0.97) == pytest.approx(40.0)
    assert tools.quantile_at(LEVELS, DAILY, 0.7) == pytest.approx(15.0)


def test_quantile_outside_range_is_clamped():
    assert tools.quantile_at(LEVELS, DAILY, 0.999) == 50.0
    assert tools.quantile_at(LEVELS, DAILY, 0.01) == 0.0


def test_quantile_float32_levels():
    lv = [0.009999999776482582, 0.8999999761581421, 0.949999988079071]
    assert tools.quantile_at(lv, [1.0, 20.0, 30.0], 0.95) == pytest.approx(30.0, abs=1e-3)


def test_demand_at_level_sums_28_days():
    assert tools.demand_at_level(_rows(), 0.95) == pytest.approx(28 * 30.0)


# --- table des niveaux -----------------------------------------------------------------------


def test_service_levels_table():
    assert tools.SERVICE_LEVELS == {"FOODS": 0.98, "HOUSEHOLD": 0.95, "HOBBIES": 0.90}
    assert set(tools.CATEGORY_LABELS) == set(tools.SERVICE_LEVELS)


# --- propose_order ---------------------------------------------------------------------------


def test_order_carries_service_level(store):
    tools.propose_order(RUN, _need(), 180, 460, "Besoin.", "supervisor")
    p = _payload(store)
    # 0.98 entre 0.95 (30) et 0.99 (50) → 45 par jour ; 28 × 45 − 100 en stock = 1 160
    assert p["service_level"] == 0.98
    assert p["qty_service_level"] == 1160
    assert (p["qty_median"], p["qty_q90"]) == (180, 460)  # inchangés
    assert "Commander 1 160 unités couvre 98 % des cas" in p["reason"]
    assert "l'alimentaire" in p["reason"]


def test_transferred_units_are_deducted(store):
    tools.propose_order(RUN, _need(cat_id="HOUSEHOLD"), 180, 460, "", "supervisor", transferred=200)
    p = _payload(store)
    assert p["service_level"] == 0.95
    assert p["qty_service_level"] == 28 * 30 - 100 - 200


def test_service_level_qty_never_below_median(store):
    tools.propose_order(RUN, _need(on_hand=2000.0), 300, 400, "", "supervisor")
    p = _payload(store)
    assert p["qty_service_level"] >= p["qty_median"] == 300


@pytest.mark.parametrize("rows", [[], _rows(7)])
def test_missing_forecast_omits_fields(store, rows):
    store["forecasts"] = rows
    tools.propose_order(RUN, _need(), 180, 460, "Besoin.", "supervisor")
    p = _payload(store)
    assert "service_level" not in p and "qty_service_level" not in p
    assert p["reason"] == "Besoin." and p["qty_median"] == 180


def test_unknown_category_omits_fields(store):
    tools.propose_order(RUN, _need(cat_id="OTHER"), 180, 460, "", "supervisor")
    assert "service_level" not in _payload(store)
