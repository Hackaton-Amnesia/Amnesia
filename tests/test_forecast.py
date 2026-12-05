"""Lot forecast : lots Timestral, horizons, backtest 28 jours, signaux, historique magasin."""

from datetime import UTC, date, datetime

import numpy as np
import pandas as pd
import pytest

from hack import db
from hack.config import ROOT, settings
from hack.forecast.signals import days_to_stockout, reliability_label, signal_kind
from hack.forecast.stores import ORDER_BY, prediction_table

START = date(2016, 1, 1)
DAYS = 120
AS_OF = date(2016, 3, 31)
ITEMS = {
    "FOODS_3_090": 20.0,
    "FOODS_3_091": 5.0,
    "HOUSEHOLD_1_118": 4.0,
}
STORES = ["CA_1", "CA_2", "TX_1"]
LEVELS = (
    0.01, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45,
    0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.99,
)  # fmt: skip


def test_reliability_label():
    assert reliability_label(0.4, 0.8) == "reliable"
    assert reliability_label(0.4, 0.5) == "watch"
    assert reliability_label(1.4, 0.8) == "watch"
    assert reliability_label(1.4, 0.99) == "unreliable"
    assert reliability_label(float("nan"), 0.8) == "watch"
    assert reliability_label(float("nan"), float("nan")) == "unreliable"


def test_batch_matrix_is_float64_with_nan_padding():
    from hack.forecast.batch import _matrix

    matrix = _matrix([np.array([1.0, 2.0]), np.array([3.0])])
    assert matrix.dtype == np.float64
    assert matrix.shape == (2, 2)
    assert np.isnan(matrix[1, 0])
    assert matrix[1, 1] == 3.0
    assert matrix[0].tolist() == [1.0, 2.0]


def test_prediction_table_names_and_primary_key():
    assert prediction_table("CA_1", 1) == "pred_CA_1_h1"
    assert prediction_table("TX_3", 7) == "pred_TX_3_h7"
    assert prediction_table("WI_2", 28) == "pred_WI_2_h28"
    assert prediction_table("CA_1", 91) == "pred_CA_1_h91"
    assert ORDER_BY == "(predicted_at, series_id, step)"
    with pytest.raises(ValueError):
        prediction_table("CA-1", 28)
    with pytest.raises(ValueError):
        prediction_table("CA_1", 13)


def test_known_covariates_cover_context_and_horizon():
    from hack.forecast.calendar import known_covariates

    days = pd.date_range("2015-12-20", periods=10, freq="D", tz="UTC")
    groups = [
        {"state_id": "CA", "ts": days.to_numpy(), "value": np.ones(10)},
        {"state_id": "TX", "ts": days[:4].to_numpy(), "value": np.ones(4)},
    ]
    known = known_covariates(groups, 7, "D", None)
    assert known.shape == (2, 3, 17)
    assert set(np.unique(known)).issubset({0.0, 1.0})
    assert known[0, 1, 5] == 1.0  # 25 décembre dans le contexte
    assert known[1, 1, 11] == 1.0  # 25 décembre dans l'horizon de la série courte


def test_weekly_covariates_keep_indicator_values():
    from hack.forecast.calendar import known_covariates

    ends = pd.to_datetime(["2015-12-27"], utc=True)
    groups = [{"state_id": "WI", "ts": ends.to_numpy(), "value": np.ones(1)}]
    known = known_covariates(groups, 2, "7D", None)
    assert known.shape == (1, 3, 3)
    assert known[0, 1, 0] == 1.0
    assert set(np.unique(known)).issubset({0.0, 1.0})


def test_signal_kind_and_stockout():
    assert signal_kind(-1) == "need"
    assert signal_kind(1) == "surplus"
    assert signal_kind(0) == "ok"
    assert days_to_stockout(5, np.array([2.0, 2.0, 2.0])) == 3
    assert days_to_stockout(0, np.array([2.0, 2.0])) == 0
    assert days_to_stockout(100, np.array([1.0, 1.0])) is None


class _Forecast:
    def __init__(self, quantiles, levels):
        self.quantiles = quantiles
        self.quantile_levels = levels
        self.median = quantiles[..., levels.index(0.5)]


def _quantiles_for(ctx: np.ndarray, prediction_length: int) -> _Forecast:
    last = np.array(
        [series[np.isfinite(series)][-1] if np.isfinite(series).any() else 0.0 for series in ctx]
    )
    quantiles = np.empty((ctx.shape[0], 1, prediction_length, len(LEVELS)))
    for j, level in enumerate(LEVELS):
        quantiles[:, 0, :, j] = last[:, None] * (0.7 + 0.6 * level)
    return _Forecast(quantiles, LEVELS)


class _GpuTensor:
    """Behaves like a torch tensor on cuda: numpy cannot read it until `.cpu()` is called."""

    def __init__(self, values: np.ndarray):
        self._values = values

    def __array__(self, *args, **kwargs):
        raise TypeError("can't convert cuda:0 device type tensor to numpy")

    def detach(self):
        return self

    def cpu(self):
        return self

    def numpy(self) -> np.ndarray:
        return self._values


def test_quantiles_read_from_gpu_tensor():
    from hack.forecast.batch import _quantiles

    forecast = _quantiles_for(np.array([[1.0, 2.0], [3.0, 4.0]]), 28)
    expected = forecast.quantiles[:, 0]
    forecast.quantiles = _GpuTensor(forecast.quantiles.astype(np.float32))

    q, levels = _quantiles(forecast, 28)

    assert q.dtype == np.float64
    assert q.shape == (2, 28, len(LEVELS))
    np.testing.assert_allclose(q, expected, rtol=1e-6)
    assert levels == list(LEVELS)


def _as_batch(context) -> np.ndarray:
    ctx = np.asarray(context, dtype=np.float64)
    if ctx.ndim == 1:
        return ctx[None, :]
    if ctx.ndim == 3:
        return ctx[:, 0, :]
    return ctx


def test_fake_forecaster_receives_known_covariates(monkeypatch):
    from hack.forecast import batch as batch_mod

    monkeypatch.setattr(batch_mod.db, "insert_rows", lambda *_a, **_k: None)
    monkeypatch.setattr(batch_mod, "append_predictions", lambda *_a, **_k: None)
    monkeypatch.setattr(batch_mod, "trace_id", lambda: "")
    seen: dict = {}

    def forecast(context, prediction_length, known_covariates=None):
        ctx = _as_batch(context)
        known = np.asarray(known_covariates, dtype=np.float64)
        seen["known"] = known.shape
        seen["ctx"] = ctx.shape
        assert known.shape == (ctx.shape[0], 3, ctx.shape[1] + prediction_length)
        return _quantiles_for(ctx, prediction_length)

    days = pd.date_range("2016-01-01", periods=30, freq="D", tz="UTC")
    group = {
        "series_id": "FOODS_1_001_CA_1",
        "state_id": "CA",
        "store_id": "CA_1",
        "cat_id": "FOODS",
        "dept_id": "FOODS_1",
        "item_id": "FOODS_1_001",
        "ts": days.to_numpy(),
        "value": np.ones(len(days)),
    }
    batch_mod.forecast_batch(
        [group],
        28,
        run_id="run-unit",
        model=forecast,
        model_name="mistralai/Timestral-123M",
        purpose="backtest",
        freq="D",
        calendar=None,
    )
    assert seen["known"] == (1, 3, 58)
    assert seen["ctx"] == (1, 30)


def test_signal_kind_rows_keep_prediction_date_on_live_rows(monkeypatch):
    from hack.forecast import batch as batch_mod

    stored: list[dict] = []
    when = datetime(2016, 4, 2, 12, 0, tzinfo=UTC)
    monkeypatch.setattr(batch_mod.db, "insert_rows", lambda *_a, **_k: None)
    monkeypatch.setattr(batch_mod, "append_predictions", lambda rows: stored.extend(rows))
    monkeypatch.setattr(batch_mod, "trace_id", lambda: "")
    monkeypatch.setattr(batch_mod.db, "now", lambda: when)
    days = pd.date_range("2016-01-01", periods=10, freq="D", tz="UTC")
    group = {
        "series_id": "FOODS_1_001_CA_1",
        "state_id": "CA",
        "store_id": "CA_1",
        "cat_id": "FOODS",
        "dept_id": "FOODS_1",
        "item_id": "FOODS_1_001",
        "ts": days.to_numpy(),
        "value": np.ones(len(days)),
    }

    def forecast(context, prediction_length, known_covariates=None):
        ctx = _as_batch(context)
        assert np.asarray(known_covariates).shape[1] == 3
        return _quantiles_for(ctx, prediction_length)

    batch_mod.forecast_batch(
        [group],
        28,
        run_id="run-unit",
        model=forecast,
        model_name="mistralai/Timestral-123M",
        purpose="live",
        freq="D",
        prefixes=(1, 7),
        calendar=None,
    )
    assert {row["horizon_days"] for row in stored} == {1, 7, 28}
    assert {row["predicted_at"] for row in stored} == {when}
    assert all(row["purpose"] == "live" for row in stored)


def _fake_model():
    calls: list[int] = []

    def forecast(context, prediction_length, known_covariates=None):
        ctx = _as_batch(context)
        known = np.asarray(known_covariates, dtype=np.float64)
        assert known.shape == (ctx.shape[0], 3, ctx.shape[1] + prediction_length)
        assert set(np.unique(known)).issubset({0.0, 1.0})
        calls.append(int(ctx.shape[0]))
        return _quantiles_for(ctx, prediction_length)

    return forecast, calls


def _fake_m5() -> pd.DataFrame:
    rng = np.random.default_rng(0)
    days = pd.date_range(START, periods=DAYS, freq="D", tz="UTC")
    frames = []
    for item, rate in ITEMS.items():
        for store in STORES:
            frames.append(
                pd.DataFrame(
                    {
                        "series_id": f"{item}_{store}",
                        "ts": days,
                        "value": rng.poisson(rate, DAYS).astype(float),
                    }
                )
            )
    return pd.concat(frames, ignore_index=True)


@pytest.fixture(scope="module")
def ch():
    try:
        db.client().command("SELECT 1")
    except Exception as exc:  # noqa: BLE001
        pytest.skip(f"ClickHouse injoignable : {exc}")
    assert settings.ch_database != "hackathon", "les tests ne touchent jamais la vraie base"
    client = db.client()
    client.command(f"DROP DATABASE IF EXISTS {db.T}")
    client.command(f"CREATE DATABASE {db.T}")
    sql = (ROOT / "sql" / "schema.sql").read_text().replace("hackathon.", f"{db.T}.")
    lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
    for stmt in "\n".join(lines).split(";"):
        if stmt.strip() and "CREATE DATABASE" not in stmt:
            client.command(stmt)
    from hack import data

    data.init_schema()
    db.insert_series(_fake_m5(), "m5")
    data.build_series_meta()
    data.build_inventory(AS_OF)
    yield
    client.command(f"DROP DATABASE IF EXISTS {db.T}")


def _store_counts(store: str, horizon: int) -> dict[str, tuple[int, datetime]]:
    table = prediction_table(store, horizon)
    rows = (
        db.client()
        .query(
            f"""
        SELECT run_id, count(), min(predicted_at)
        FROM {db.T}.{table}
        GROUP BY run_id
        """,
        )
        .result_rows
    )
    return {run_id: (int(n), predicted) for run_id, n, predicted in rows}


def test_run_batches_horizons_and_signals(ch, monkeypatch):
    from hack.forecast import reliability, run

    forecast, calls = _fake_model()
    result = run(
        "run-test",
        AS_OF,
        states=["CA"],
        top_n=2,
        forecaster=forecast,
        batch_size=8,
        model_name="mistralai/Timestral-123M",
    )

    # Depuis #16, `select_series` rend les mêmes produits dans tous les magasins de l'État
    # (l'union des meilleurs de chaque magasin) : le nombre de séries dépend des données,
    # avec au moins top_n produits × 2 magasins.
    n_series = result["n_series_daily"]
    assert n_series >= 4
    assert result["n_series_weekly"] == n_series
    assert calls and min(calls) > 1
    assert sum(result["signals"].values()) == n_series

    signals = db.client().query_df(
        f"SELECT * FROM {db.T}.signals WHERE run_id = {{run:String}}",
        parameters={"run": "run-test"},
    )
    assert set(signals["state_id"]) == {"CA"}
    assert set(signals["horizon_days"]) == {28}
    assert set(signals["kind"]) <= {"need", "surplus", "ok"}
    assert set(signals["reliability"]) <= {"reliable", "watch", "unreliable"}
    gap = signals["on_hand"].to_numpy() - signals["demand_median"].to_numpy()
    assert np.allclose(signals["gap_median"].to_numpy(), gap)
    assert (signals["demand_q90"] >= signals["demand_median"]).all()

    forecasts = (
        db.client()
        .query(
            f"""
        SELECT purpose, uniqExact(series_id), max(step), uniqExact(forecast_id)
        FROM {db.T}.forecasts
        WHERE run_id = {{run:String}}
        GROUP BY purpose
        ORDER BY purpose
        """,
            parameters={"run": "run-test"},
        )
        .result_rows
    )
    by_purpose = {row[0]: row[1:] for row in forecasts}
    assert by_purpose["live"][1] == 28
    assert by_purpose["backtest"][1] == 28
    lengths = (
        db.client()
        .query(
            f"""
        SELECT series_id, purpose, toString(forecast_id), count() AS n
        FROM {db.T}.forecasts
        WHERE run_id = {{run:String}}
        GROUP BY series_id, purpose, forecast_id
        """,
            parameters={"run": "run-test"},
        )
        .result_rows
    )
    by_series: dict[tuple[str, str], set[int]] = {}
    for series_id, purpose, _forecast_id, n in lengths:
        by_series.setdefault((series_id, purpose), set()).add(int(n))
    for series_id in signals["series_id"]:
        assert by_series[(series_id, "live")] == {1, 7, 13, 28}
        assert by_series[(series_id, "backtest")] == {28}
    same_step = (
        db.client()
        .query(
            f"""
        SELECT count() = 0 FROM (
            SELECT series_id, step, uniqExact(median) AS medians
            FROM {db.T}.forecasts
            WHERE run_id = {{run:String}} AND purpose = 'live' AND step <= 7
              AND forecast_id IN (
                  SELECT forecast_id FROM {db.T}.forecasts
                  WHERE run_id = {{run:String}} AND purpose = 'live'
                  GROUP BY forecast_id
                  HAVING count() IN (1, 7, 28)
              )
            GROUP BY series_id, step
            HAVING medians > 1
        )
        """,
            parameters={"run": "run-test"},
        )
        .result_rows[0][0]
    )
    assert same_step == 1

    backtests = db.client().query_df(
        f"""
        SELECT model_name, mase, wql, coverage_80
        FROM {db.T}.backtests
        WHERE run_id = {{run:String}}
        """,
        parameters={"run": "run-test"},
    )
    assert set(backtests["model_name"]) == {"mistralai/Timestral-123M", "seasonal_naive"}
    assert backtests["mase"].notna().all()
    timestral = backtests[backtests.model_name == "mistralai/Timestral-123M"]
    assert timestral["coverage_80"].between(0, 1).all()
    assert timestral["wql"].notna().all()
    assert reliability("CA_1", "FOODS", "run-test") in {"reliable", "watch", "unreliable"}
    assert reliability("TX_1", "FOODS", "run-test") == "unreliable"

    before = _store_counts("CA_1", 28)
    assert set(before) == {"run-test"}
    first_n, first_at = before["run-test"]
    assert first_n == (n_series // 2) * 28  # les séries de CA_1 : la moitié des deux magasins
    monkeypatch.setattr(
        "hack.forecast.batch.db.now",
        lambda: datetime(2099, 1, 2, tzinfo=UTC),
    )
    run(
        "run-test-2",
        AS_OF,
        states=["CA"],
        top_n=2,
        forecaster=forecast,
        batch_size=8,
        model_name="mistralai/Timestral-123M",
    )
    after = _store_counts("CA_1", 28)
    assert set(after) == {"run-test", "run-test-2"}
    assert after["run-test"] == (first_n, first_at)
    assert after["run-test-2"][0] == first_n
    assert after["run-test-2"][1] != first_at
    weekly = _store_counts("CA_1", 91)
    assert set(weekly) == {"run-test", "run-test-2"}
    missing = (
        db.client()
        .query(
            "SELECT count() FROM system.tables WHERE database = {db:String} AND name = 'pred_TX_1_h28'",
            parameters={"db": db.T},
        )
        .result_rows[0][0]
    )
    assert missing == 0
