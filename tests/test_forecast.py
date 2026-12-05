"""Lot forecast : lots Timestral, horizons, backtest 28 jours, signaux, historique magasin."""

from datetime import UTC, date, datetime

import numpy as np
import pandas as pd
import pytest

from hack import db
from hack.config import ROOT, settings
from hack.forecast.signals import days_to_stockout, reliability_label, signal_kind
from hack.forecast.stock import (
    build_prediction_rows,
    daily_on_hand,
    daily_units,
    weekly_on_hand,
    weekly_units,
)
from hack.forecast.stores import (
    ORDER_BY,
    append_stock_rows,
    insert_sql,
    prediction_ddl,
    prediction_table,
    qualified_prediction,
    store_database,
)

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
    assert store_database("CA_1") == "store_ca_1"
    assert store_database("TX_3") == "store_tx_3"
    assert store_database("WI_2") == "store_wi_2"
    assert prediction_table(1) == "pred_h1"
    assert prediction_table(7) == "pred_h7"
    assert prediction_table(28) == "pred_h28"
    assert prediction_table(91) == "pred_h91"
    assert qualified_prediction("CA_4", 28) == "store_ca_4.pred_h28"
    assert qualified_prediction("WI_1", 91) == "store_wi_1.pred_h91"
    assert ORDER_BY == "(predicted_at, series_id, step)"
    with pytest.raises(ValueError):
        store_database("CA-1")
    with pytest.raises(ValueError):
        prediction_table(13)
    with pytest.raises(ValueError):
        qualified_prediction("CA_1", 13)


def test_prediction_sql_is_append_only_merge_tree():
    ddl = prediction_ddl("CA_1", 1)
    assert "CREATE TABLE IF NOT EXISTS store_ca_1.pred_h1" in ddl
    assert "ENGINE = MergeTree" in ddl
    assert "ReplacingMergeTree" not in ddl
    assert "ORDER BY (predicted_at, series_id, step)" in ddl
    assert "on_hand_median" in ddl and "on_hand_q10" in ddl and "on_hand_q90" in ddl
    assert "demand_median" in ddl and "demand_q10" in ddl and "demand_q90" in ddl
    assert "DELETE" not in ddl.upper()
    for horizon, name in ((1, "pred_h1"), (7, "pred_h7"), (28, "pred_h28"), (91, "pred_h91")):
        assert prediction_ddl("TX_2", horizon).split("(", 1)[0].endswith(
            f"store_tx_2.{name}\n"
        ) or name in prediction_ddl("TX_2", horizon)


def test_stock_history_gaps_week_end_level_and_zero_sales():
    """Le stock prévu est la série on_hand : trou = NaN, semaine = niveau du dernier jour."""
    as_of = date(2016, 5, 8)
    daily = daily_on_hand(
        ["2016-05-01", "2016-05-03", "2016-05-10"],
        [5, 7, 9],
        as_of,
    )
    assert list(daily.index.strftime("%Y-%m-%d")) == [
        "2016-05-01",
        "2016-05-02",
        "2016-05-03",
        "2016-05-04",
        "2016-05-05",
        "2016-05-06",
        "2016-05-07",
        "2016-05-08",
    ]
    assert daily.iloc[0] == 5
    assert np.isnan(daily.iloc[1])
    assert daily.iloc[2] == 7
    assert np.isnan(daily.iloc[-1])
    assert 9 not in daily.to_numpy()

    weekly = weekly_on_hand(daily, as_of)
    assert list(weekly.index.strftime("%Y-%m-%d")) == ["2016-05-01", "2016-05-08"]
    assert weekly.iloc[0] == 5
    assert np.isnan(weekly.iloc[1])
    assert weekly.sum(skipna=True) == 5  # pas la somme des jours

    units = daily_units(["2016-05-01", "2016-05-03"], [2, 4], daily.index)
    assert units.loc[pd.Timestamp("2016-05-01", tz="UTC")] == 2
    assert units.loc[pd.Timestamp("2016-05-02", tz="UTC")] == 0
    weeks = weekly_units(units, weekly.index)
    assert weeks.iloc[0] == 2  # semaine finissant le 1er : seulement ce jour
    assert weeks.iloc[1] == 4  # 2 au 1er est hors de la fenêtre 2–8 mai


class _Memory:
    def __init__(self) -> None:
        self.tables: dict[str, list[dict]] = {}
        self.sql: list[str] = []

    def insert(self, table: str, rows: list[dict]) -> None:
        self.sql.append(insert_sql(table, rows))
        self.tables.setdefault(table, []).extend(rows)


def _stock_row(when: datetime, run_id: str) -> dict:
    return {
        "run_id": run_id,
        "series_id": "FOODS_3_090_CA_1",
        "item_id": "FOODS_3_090",
        "cat_id": "FOODS",
        "dept_id": "FOODS_3",
        "state_id": "CA",
        "store_id": "CA_1",
        "horizon_days": 1,
        "step": 1,
        "ts": datetime(2016, 5, 23, tzinfo=UTC),
        "on_hand_median": 8.0,
        "on_hand_q10": 4.0,
        "on_hand_q90": 12.0,
        "demand_median": 3.0,
        "demand_q10": 1.0,
        "demand_q90": 5.0,
        "forecast_id": "11111111-1111-1111-1111-111111111111",
        "model_name": "mistralai/Timestral-209M",
        "model_size": "209M",
        "purpose": "live",
        "predicted_at": when,
    }


def test_second_stock_run_appends_and_keeps_the_first_predicted_at():
    memory = _Memory()
    first = datetime(2016, 5, 23, 8, tzinfo=UTC)
    second = datetime(2016, 5, 24, 8, tzinfo=UTC)
    append_stock_rows([_stock_row(first, "run-a")], memory)
    append_stock_rows([_stock_row(second, "run-b")], memory)
    stored = memory.tables["store_ca_1.pred_h1"]
    assert len(stored) == 2
    assert stored[0]["predicted_at"] == first
    assert stored[1]["predicted_at"] == second
    assert all(sql.startswith("INSERT INTO store_ca_1.pred_h1") for sql in memory.sql)
    assert all("DELETE" not in sql.upper() and "ALTER" not in sql.upper() for sql in memory.sql)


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


def test_prediction_rows_name_stock_and_keep_predicted_at():
    when = datetime(2016, 4, 2, 12, 0, tzinfo=UTC)
    future = pd.date_range("2016-04-03", periods=28, freq="D", tz="UTC")
    ids = iter(
        [
            "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1",
            "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2",
            "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3",
        ]
    )
    on_hand = np.arange(1, 29, dtype=float)
    demand = on_hand + 10
    rows = build_prediction_rows(
        meta={
            "series_id": "FOODS_1_001_CA_1",
            "item_id": "FOODS_1_001",
            "cat_id": "FOODS",
            "dept_id": "FOODS_1",
            "state_id": "CA",
            "store_id": "CA_1",
        },
        future=future,
        on_hand_median=on_hand,
        on_hand_q10=on_hand - 1,
        on_hand_q90=on_hand + 1,
        demand_median=demand,
        demand_q10=demand - 1,
        demand_q90=demand + 1,
        lengths=(1, 7, 28),
        freq="D",
        run_id="run-unit",
        model_name="mistralai/Timestral-209M",
        model_size="209M",
        predicted_at=when,
        new_id=lambda: next(ids),
    )
    assert {row["horizon_days"] for row in rows} == {1, 7, 28}
    assert {row["predicted_at"] for row in rows} == {when}
    assert all(row["purpose"] == "live" for row in rows)
    assert "median" not in rows[0]
    assert rows[0]["on_hand_median"] == 1.0
    assert rows[0]["demand_median"] == 11.0
    assert sum(row["horizon_days"] == 28 for row in rows) == 28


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


def test_run_batches_horizons_and_signals(ch):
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
    assert result["stock"] is None


class _StoreSql:
    """Faux client des bases magasin : garde le SQL reçu, rend des lignes comme ClickHouse."""

    def __init__(self) -> None:
        self.sql: list[str] = []

    def query(self, sql: str) -> list[dict]:
        import re

        self.sql.append(sql)
        if "GROUP BY item_id" in sql:
            return [{"item_id": "FOODS_3_090"}]
        if ".catalog" in sql:
            return [{"item_id": "FOODS_3_090", "cat_id": "FOODS", "dept_id": "FOODS_3"}]
        day = re.search(r"toString\(date\) AS (\w+)", sql).group(1)
        value = "on_hand" if ".inventory" in sql else "units"
        return [
            {day: "2016-04-23", "item_id": "FOODS_3_090", value: 5.0},
            {day: "2016-04-24", "item_id": "FOODS_3_090", value: 3.0},
        ]


def test_store_queries_never_compare_the_text_alias_date_to_a_date():
    """`toString(date) AS date ... WHERE date <= toDate(...)` : erreur 386 sur le vrai serveur.

    Une requête qui garde l'alias `date` doit porter `prefer_column_name_to_alias = 1`.
    """
    from hack.forecast.stock import _load_store

    client = _StoreSql()
    loaded = _load_store(client, "CA_1", date(2016, 4, 24), 1)

    assert [item["series_id"] for item in loaded] == ["FOODS_3_090_CA_1"]
    assert loaded[0]["on_hand"].iloc[-1] == 3.0
    assert loaded[0]["demand"].iloc[-1] == 3.0
    filtered = [sql for sql in client.sql if "WHERE" in sql and "date <=" in sql]
    assert len(filtered) == 3
    risky = [sql for sql in filtered if " AS date" in sql]
    assert all("prefer_column_name_to_alias = 1" in sql for sql in risky)


def test_stock_forecast_reports_each_model_call_to_the_trace(monkeypatch):
    """AGENTS.md §4 : un span par appel Timestral, aussi pour le stock. Pas de matrice dedans."""
    from hack.forecast import stock as stock_mod

    reported: list[dict] = []
    monkeypatch.setattr(
        stock_mod.langfuse, "update_current_span", lambda **fields: reported.append(fields)
    )
    calls: list[int] = []

    def forecast(context, prediction_length, known_covariates=None):
        ctx = _as_batch(context)
        calls.append(ctx.shape[0])
        return _quantiles_for(ctx, prediction_length)

    days = pd.date_range("2016-01-01", periods=30, freq="D", tz="UTC")
    groups = [
        {
            "series_id": f"FOODS_1_00{i}_CA_1",
            "state_id": "CA",
            "store_id": "CA_1",
            "cat_id": "FOODS",
            "dept_id": "FOODS_1",
            "item_id": f"FOODS_1_00{i}",
            "ts": days.to_numpy(),
            "value": np.full(len(days), float(i)),
        }
        for i in (1, 2, 3)
    ]
    found = stock_mod._forecast_quantiles(
        forecast, groups, 28, "D", None, 2,
        target="on_hand", model_name="mistralai/Timestral-123M", run_id="run-unit",
    )  # fmt: skip

    assert calls == [2, 1]  # 3 séries, lots de 2 : deux appels au modèle
    assert set(found) == {g["series_id"] for g in groups}
    assert found["FOODS_1_001_CA_1"]["median"].shape == (28,)
    assert [r["input"]["series_ids"] for r in reported] == [
        ["FOODS_1_001_CA_1", "FOODS_1_002_CA_1"],
        ["FOODS_1_003_CA_1"],
    ]
    first = reported[0]
    assert first["input"] == {
        "target": "on_hand",
        "series_ids": ["FOODS_1_001_CA_1", "FOODS_1_002_CA_1"],
        "horizon": 28,
        "freq": "D",
        "context_length": 30,
        "model": "mistralai/Timestral-123M",
    }
    assert first["output"]["n_series"] == 2
    assert first["metadata"] == {"run_id": "run-unit", "purpose": "stock"}
