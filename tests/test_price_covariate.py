"""Covariable prix optionnelle (HACK_PRICE_COVARIATE=1). Sans base ni réseau."""

import numpy as np
import pandas as pd

from hack.forecast import calendar as cal
from hack.forecast.calendar import CHANNELS, known_covariates


def _groups():
    days = pd.date_range("2016-01-01", periods=10, freq="D", tz="UTC")
    return [
        {
            "series_id": "A",
            "state_id": "TX",
            "store_id": "TX_1",
            "item_id": "FOODS_1_001",
            "ts": days.to_numpy(),
            "value": np.arange(10, dtype=np.float64),
        },
        {
            "series_id": "B",
            "state_id": "TX",
            "store_id": "TX_2",
            "item_id": "FOODS_1_002",
            "ts": days[3:].to_numpy(),
            "value": np.arange(7, dtype=np.float64),
        },
    ]


def _prices():
    # Prix de A : 2.0 puis baisse à 1.0 le 2016-01-06, et un prix futur (après l'historique)
    # à 100.0 qui ne doit jamais être lu. B n'a aucun prix.
    dates = pd.date_range("2016-01-01", "2016-01-15", freq="D")
    price = [2.0 if d < pd.Timestamp("2016-01-06") else 1.0 for d in dates]
    price = [100.0 if d > pd.Timestamp("2016-01-10") else p for d, p in zip(dates, price)]
    return pd.DataFrame(
        {"store_id": "TX_1", "item_id": "FOODS_1_001", "date": dates, "sell_price": price}
    )


def test_flag_off_by_default(monkeypatch):
    monkeypatch.delenv("HACK_PRICE_COVARIATE", raising=False)
    assert cal.price_enabled() is False
    monkeypatch.setenv("HACK_PRICE_COVARIATE", "1")
    assert cal.price_enabled() is True


def test_off_output_identical_to_today():
    groups = _groups()
    base = known_covariates(groups, 5, "D", None)
    assert base.shape == (2, len(CHANNELS), 15)
    np.testing.assert_array_equal(base, known_covariates(groups, 5, "D", None, None))
    np.testing.assert_array_equal(
        base, known_covariates(groups, 5, "D", None, _prices(), with_price=False)
    )


def test_on_adds_one_channel_around_one():
    groups = _groups()
    base = known_covariates(groups, 5, "D", None)
    known = known_covariates(groups, 5, "D", None, _prices(), with_price=True)
    assert known.shape == (2, len(CHANNELS) + 1, 15)
    np.testing.assert_array_equal(known[:, : len(CHANNELS)], base)
    price = known[0, len(CHANNELS)]
    # Moyenne de l'historique = 1.5 : 2/1.5 puis 1/1.5, centré autour de 1.
    assert np.isclose(price[:10].mean(), 1.0)
    assert np.allclose(price[:5], 2.0 / 1.5)
    assert np.allclose(price[5:10], 1.0 / 1.5)


def test_on_never_reads_after_history():
    known = known_covariates(_groups(), 5, "D", None, _prices(), with_price=True)
    future = known[0, len(CHANNELS), 10:]
    # Le futur reçoit le dernier prix connu (1.0 / 1.5), jamais le 100.0 postérieur.
    assert np.allclose(future, 1.0 / 1.5)
    assert known.max() < 2.0


def test_missing_price_is_one():
    known = known_covariates(_groups(), 5, "D", None, _prices(), with_price=True)
    np.testing.assert_array_equal(known[1, len(CHANNELS)], np.ones(15))
    empty = known_covariates(_groups(), 5, "D", None, None, with_price=True)
    np.testing.assert_array_equal(empty[:, len(CHANNELS)], np.ones((2, 15)))


def test_weekly_on_has_extra_channel():
    groups = _groups()
    known = known_covariates(groups, 2, "7D", None, _prices(), with_price=True)
    assert known.shape[1] == len(CHANNELS) + 1
    assert np.all(np.isfinite(known))


def test_load_prices_single_query_filters_as_of(monkeypatch):
    calls = []

    class FakeClient:
        def query_df(self, sql, parameters=None):
            calls.append((sql, parameters))
            return _prices()

    monkeypatch.setattr(cal.db, "client", lambda: FakeClient())
    frame = cal.load_prices(_groups(), "2016-01-10")
    assert frame is not None
    assert len(calls) == 1
    sql, params = calls[0]
    assert "c.date <= {as_of:Date}" in sql
    assert params["as_of"] == "2016-01-10"
    assert sorted(params["pairs"]) == [("TX_1", "FOODS_1_001"), ("TX_2", "FOODS_1_002")]
