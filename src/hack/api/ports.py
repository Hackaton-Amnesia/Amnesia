"""Plug points between the engine and the other lots.

Two stages can each be "real" or "stub":
- forecast : hack.forecast.run            (lot forecast)
- agents   : hack.agents.run_state / run_supervisor   (lot agents)

A stage is "real" as soon as its module can be imported; otherwise a stub fills in with
placeholder content so the rest of the run still works. Every run says which is which in
`run.stages`, and the UI must show it: stub content is never real data.
"""

import importlib
import logging
import os
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Protocol

from hack.api.impact import misses_from_rows
from hack.api.kpis import NoKpis
from hack.api.mock import NEEDS, STORES, TRANSFERS, _alert, _fake_forecast
from hack.api.models import Alert, BacktestSummary, Forecast, Need, StateReport, SupervisorReport

log = logging.getLogger("hack.api")


@dataclass
class ForecastOutcome:
    alerts: list[Alert]
    backtest: BacktestSummary | None
    summary: str


class Store(Protocol):
    def propose(self, *, run_id: str, kind: str, payload: dict, rationale: str) -> str: ...
    def list_actions(self, run_id: str) -> list: ...


# ---------- stubs ----------


def stub_forecast(run_id: str, as_of: date, states: list[str]) -> ForecastOutcome:
    alerts = [
        _alert(s, dst, item, days, rel)
        for s in states
        for item, _src, dst, _m, _q, rel, days in TRANSFERS[s]
    ]
    alerts += [
        _alert(s, store, item, days, rel)
        for s in states
        for item, store, _m, _q, rel, days in NEEDS[s]
    ]
    return ForecastOutcome(
        alerts=sorted(alerts, key=lambda a: a.days_to_stockout),
        backtest=None,  # no invented accuracy figure: the backtest only exists with the real pipeline
        summary="Contenu de démonstration : la chaîne de prévision n'est pas encore branchée",
    )


def stub_state(run_id: str, state: str, as_of: date, store: Store) -> StateReport:
    transfers = []
    for item, src, dst, med, q90, rel, days in TRANSFERS[state]:
        reason = f"{dst} sera en rupture dans {days} jours ; {src} a plus de 40 jours de stock."
        payload = {
            "kind": "transfer", "item_id": item, "from_store": src, "to_store": dst,
            "qty_median": med, "qty_q90": q90, "reason": reason, "forecast_id": "stub",
            "reliability": rel, "proposed_by": f"state_agent_{state}",
        }  # fmt: skip
        transfers.append(
            store.propose(run_id=run_id, kind="transfer", payload=payload, rationale=reason)
        )
    needs = [
        Need(store_id=s, item_id=i, qty_median=m, qty_q90=q) for i, s, m, q, _r, _d in NEEDS[state]
    ]
    return StateReport(
        state=state,
        summary=f"[démonstration] {len(transfers)} transferts proposés dans {len(STORES[state])} magasins, "
        f"{len(needs)} besoins en alimentaire à commander.",
        transfers=transfers,
        unmet_needs=needs,
    )


def stub_supervisor(run_id: str, states: list[str], store: Store) -> SupervisorReport:
    orders, refused = (
        [],
        [a for a in store.list_actions(run_id) if a.kind == "transfer" and a.status == "rejected"],
    )
    wanted = [
        (s, item, shop, med, q90, rel, f"Rupture prévue dans {days} jours ; alimentaire, donc commande fournisseur.")
        for s in states for item, shop, med, q90, rel, days in NEEDS[s]
    ]  # fmt: skip
    wanted += [
        (t.state_id, t.item_id, t.to_store, t.qty_median, t.qty_q90, t.reliability,
         f"Transfert depuis {t.from_store} refusé par {t.decided_by} : le besoin reste ouvert.")
        for t in refused
    ]  # fmt: skip
    for _state, item, shop, med, q90, rel, reason in wanted:
        payload = {
            "kind": "order", "item_id": item, "store_id": shop, "qty_median": med, "qty_q90": q90,
            "reason": reason, "forecast_id": "stub", "reliability": rel, "proposed_by": "supervisor",
        }  # fmt: skip
        orders.append(store.propose(run_id=run_id, kind="order", payload=payload, rationale=reason))
    return SupervisorReport(
        summary=f"[démonstration] {len(orders)} commandes fournisseur proposées pour {len(states)} États.",
        orders=orders,
        notes=f"{len(refused)} transfert(s) refusé(s) repris en commande." if refused else "",
    )


def stub_series(run_id: str, series_id: str, as_of: date, horizon: int) -> Forecast:
    forecast = _fake_forecast(series_id, as_of, horizon)
    forecast.mock = True
    return forecast


# ---------- real adapters (contract: AGENTS.md section 5.3) ----------


def real_forecast(run_id: str, as_of: date, states: list[str]) -> ForecastOutcome:
    from hack import data, db, forecast

    forecast.init_schema()  # table `signals` (CREATE IF NOT EXISTS)
    # The chain compares demand with the simulated stock of lot data: make sure it exists for
    # this date (kept as is when already built).
    data.build_inventory(as_of)
    # HACK_TOP_N: products per store and category. Lower it for a quick run on a laptop CPU.
    top_n = int(os.getenv("HACK_TOP_N", "50"))
    started = datetime.now(UTC) - timedelta(seconds=5)
    out = forecast.run(run_id, as_of, states=states, top_n=top_n)
    rows = db.client().query(
        f"SELECT state_id, store_id, cat_id, item_id, series_id, days_to_stockout, reliability "
        f"FROM {db.T}.signals WHERE run_id = {{r:String}} AND kind = 'need' "
        f"AND days_to_stockout IS NOT NULL ORDER BY days_to_stockout LIMIT 200",
        parameters={"r": run_id},
    )
    alerts = [Alert(**dict(zip(rows.column_names, r, strict=True))) for r in rows.result_rows]
    summary = _summary(out)
    sql = _selection_sql(started)
    if sql:  # "<SQL> — <note>": the shape the interface splits into a SQL panel (splitSql)
        from hack.config import settings

        call = f"appel Timestral : {settings.timestral_model}, top_n={top_n} par État et catégorie"
        summary = f"{sql} — {summary}, {call}"
    return ForecastOutcome(alerts=alerts, backtest=read_backtest(run_id), summary=summary)


def _selection_sql(since: datetime) -> str:
    """The series selection `data.select_series` really ran for this run, read back from
    ClickHouse's query log (values included). Empty when the log has nothing or is not
    readable (local server, missing grant): the summary then stays as before."""
    from hack import db

    try:
        rows = (
            db.client()
            .query(
                "SELECT query FROM clusterAllReplicas('default', system.query_log) "
                "WHERE type = 'QueryFinish' AND event_time >= {since:DateTime} "
                "AND position(query, {meta:String}) > 0 AND query LIKE '%BY state_id, cat_id%' "
                "AND query NOT LIKE '%query_log%' ORDER BY event_time LIMIT 1",
                parameters={"since": since.replace(tzinfo=None), "meta": f"{db.T}.series_meta"},
            )
            .result_rows
        )
    except Exception as err:  # noqa: BLE001 - the SQL text is a display bonus, never a failure
        log.warning("selection SQL not found in query_log: %s", err)
        return ""
    return " ".join(rows[0][0].split()).removesuffix(" FORMAT Native") if rows else ""


def read_backtest(run_id: str) -> BacktestSummary | None:
    """Average backtest scores of a run, Timestral against the seasonal-naive baseline."""
    from hack import db

    r = (
        db.client()
        .query(
            f"SELECT uniqExactIf(series_id, model_name != 'seasonal_naive'), "
            f"avgIf(mase, model_name != 'seasonal_naive'), avgIf(wql, model_name != 'seasonal_naive'), "
            f"avgIf(coverage_80, model_name != 'seasonal_naive'), "
            f"avgIf(mase, model_name = 'seasonal_naive'), any(horizon) "
            f"FROM {db.T}.backtests WHERE run_id = {{r:String}} AND isFinite(mase)",
            parameters={"r": run_id},
        )
        .result_rows[0]
    )
    if not r[0]:
        return None
    # Par série : MASE Timestral contre MASE naïf saisonnier, pour lister les ratés.
    per_series = (
        db.client()
        .query(
            f"SELECT series_id, avgIf(mase, model_name != 'seasonal_naive'), "
            f"avgIf(mase, model_name = 'seasonal_naive') "
            f"FROM {db.T}.backtests WHERE run_id = {{r:String}} AND isFinite(mase) "
            f"GROUP BY series_id",
            parameters={"r": run_id},
        )
        .result_rows
    )
    return BacktestSummary(
        n_series=int(r[0]), mase=round(r[1], 4), wql=round(r[2], 4), coverage_80=round(r[3], 4),
        naive_mase=round(r[4], 4) if r[4] == r[4] else 1.0, horizon_days=int(r[5]),
        misses=misses_from_rows(per_series),
    )  # fmt: skip


def real_state(run_id: str, state: str, as_of: date, store: Store) -> StateReport:
    from hack import agents

    raw = dict(_plain(agents.run_state(run_id, state)))
    # The agent's alerts are a short form (store, item, days, reliability). The engine already
    # holds the complete alerts read from `signals` and attaches them to the report itself.
    raw["alerts"] = []
    return StateReport.model_validate(raw)


def real_supervisor(run_id: str, states: list[str], store: Store) -> SupervisorReport:
    from hack import agents

    return SupervisorReport.model_validate(_plain(agents.run_supervisor(run_id)))


def real_series(run_id: str, series_id: str, as_of: date, horizon: int) -> Forecast:
    """History from raw_series, fan and backtest from the `forecasts` rows of this run."""
    from hack import db

    c, steps = db.client(), 28 if horizon == 28 else 13
    fc = c.query(
        f"SELECT toString(forecast_id), purpose, toDate(ts), median, quantile_levels, quantiles, "
        f"model_size, made_at, step FROM {db.T}.forecasts "
        f"WHERE run_id = {{r:String}} AND series_id = {{s:String}} ORDER BY made_at, step",
        parameters={"r": run_id, "s": series_id},
    ).result_rows
    live = _pick(fc, "live", steps)
    if not live:
        raise LookupError(f"no {steps}-step forecast for {series_id} in run {run_id}")
    back = _pick(fc, "backtest", 28)
    hist = c.query(
        f"SELECT toDate(ts), value FROM {db.T}.raw_series FINAL WHERE series_id = {{s:String}} "
        f"AND toDate(ts) <= {{a:Date}} AND toDate(ts) > {{a:Date}} - 120 ORDER BY ts",
        parameters={"s": series_id, "a": as_of},
    ).result_rows
    actual = dict(hist)
    if steps == 13:  # weekly forecast against weekly history: full weeks ending at as_of
        tail = hist[-(len(hist) // 7) * 7 :] if len(hist) >= 7 else []
        hist = [
            (tail[i + 6][0], sum(v for _, v in tail[i : i + 7])) for i in range(0, len(tail), 7)
        ]
    return Forecast(
        series_id=series_id, horizon_days=horizon, step="day" if steps == 28 else "week",
        made_at=live[0][7], model_size=live[0][6], forecast_id=live[0][0],
        history={"ts": [h[0] for h in hist], "value": [h[1] for h in hist]},
        forecast=_fan(live),
        backtest={**_fan(back), "actual": [actual.get(r[2], 0.0) for r in back]},
    )  # fmt: skip


def _pick(rows: list, purpose: str, steps: int) -> list:
    """The most recent forecast of that purpose with that many steps."""
    by_id: dict[str, list] = {}
    for r in rows:
        if r[1] == purpose:
            by_id.setdefault(r[0], []).append(r)
    fits = [g for g in by_id.values() if len(g) == steps]
    return fits[-1] if fits else []


def _fan(rows: list) -> dict:
    def at(row: tuple, level: float) -> float:
        levels = [round(float(x), 2) for x in row[4]]
        return float(row[5][levels.index(level)]) if level in levels else float(row[3])

    return {
        "ts": [r[2] for r in rows], "median": [float(r[3]) for r in rows],
        "q10": [at(r, 0.1) for r in rows], "q90": [at(r, 0.9) for r in rows],
    }  # fmt: skip


def _plain(obj: Any) -> Any:
    return obj.model_dump() if hasattr(obj, "model_dump") else obj


def _summary(out: Any) -> str:
    if isinstance(out, dict):
        return ", ".join(
            f"{k}={v}" for k, v in list(out.items())[:6] if not isinstance(v, (dict, list))
        )
    return "Prévisions, backtest et signaux écrits dans ClickHouse"


# ---------- wiring ----------


def _available(module: str, *names: str) -> bool:
    try:
        mod = importlib.import_module(module)
    except Exception as err:  # noqa: BLE001 - a broken import must not take the API down
        log.warning("%s not available, using the stub: %s", module, err)
        return False
    return all(callable(getattr(mod, n, None)) for n in names)


class Ports:
    """What the engine calls. `stages` tells which parts are real."""

    def __init__(
        self, forecast: str | None = None, agents: str | None = None, kpis: Any = None
    ) -> None:
        self.kpis = kpis or NoKpis()  # stock and demand per store / department / item
        self.stages = {
            "forecast": forecast or ("real" if _available("hack.forecast", "run") else "stub"),
            "agents": agents
            or ("real" if _available("hack.agents", "run_state", "run_supervisor") else "stub"),
        }
        real_fc, real_ag = self.stages["forecast"] == "real", self.stages["agents"] == "real"
        self.forecast = real_forecast if real_fc else stub_forecast
        self.series = real_series if real_fc else stub_series
        self.state = real_state if real_ag else stub_state
        self.supervisor = real_supervisor if real_ag else stub_supervisor
