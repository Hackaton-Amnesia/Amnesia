"""Agent tools (AGENTS.md §4). Every quantity is read from ClickHouse, never from the model."""

import json

from hack import actions, db
from hack.config import settings
from hack.tracing import observe

TABLES = {"signals", "forecasts", "backtests", "actions", "agent_outputs"}
SAFETY_STOCK_DAYS = 7  # days of median demand kept at the source store of a transfer


def query_rows(table: str, **where) -> list[dict]:
    """SELECT * with equality filters; a list/tuple value means IN."""
    if table not in TABLES:
        raise ValueError(table)
    conds, params = [], {}
    for k, v in where.items():
        if not k.isidentifier():
            raise ValueError(k)
        if isinstance(v, list | tuple):
            conds.append(f"toString({k}) IN {{{k}:Array(String)}}")
            params[k] = [str(x) for x in v]
        else:
            conds.append(f"toString({k}) = {{{k}:String}}")
            params[k] = str(v)
    final = " FINAL" if table == "actions" else ""
    sql = f"SELECT * FROM {settings.ch_database}.{table}{final}"
    if conds:
        sql += " WHERE " + " AND ".join(conds)
    res = db.client().query(sql, parameters=params)
    return [dict(zip(res.column_names, r, strict=True)) for r in res.result_rows]


@observe(name="tool.get_signals")
def get_signals(run_id: str, state: str, kind: str) -> list[dict]:
    return query_rows("signals", run_id=run_id, state_id=state, kind=kind)


@observe(name="tool.get_forecast")
def get_forecast(run_id: str, series_id: str, horizon: int = 28) -> list[dict]:
    rows = query_rows("forecasts", run_id=run_id, series_id=series_id)
    return sorted((r for r in rows if r["step"] <= horizon), key=lambda r: r["step"])


@observe(name="tool.get_backtest")
def get_backtest(run_id: str, store_id: str, cat_id: str) -> list[dict]:
    rows = query_rows("backtests", run_id=run_id)
    return [
        r
        for r in rows
        if r["series_id"].startswith(f"{cat_id}_") and r["series_id"].endswith(f"_{store_id}")
    ]


def _num(x: float) -> int:
    return max(0, round(x))


@observe(name="tool.propose_transfer")
def propose_transfer(run_id: str, need: dict, source: dict, reason: str, proposed_by: str) -> str:
    """Quantities: min(need, surplus) per quantile; prudent cap on unreliable signals."""
    qty_median = min(-need["gap_median"], source["gap_median"])
    qty_q90 = min(-need["gap_q90"], source["gap_q90"])
    reliability = (
        "unreliable" if "unreliable" in (need["reliability"], source["reliability"]) else "reliable"
    )
    if reliability == "unreliable":
        daily = source["demand_median"] / max(source["horizon_days"], 1)
        spare = source["on_hand"] - SAFETY_STOCK_DAYS * daily
        qty_median, qty_q90 = min(qty_median, spare), min(qty_q90, spare)
        reason += (
            f" Prévision non fiable (unreliable) : quantité prudente, "
            f"{SAFETY_STOCK_DAYS} jours de stock de sécurité gardés à {source['store_id']}."
        )
    payload = {
        "kind": "transfer",
        "item_id": need["item_id"],
        "from_store": source["store_id"],
        "to_store": need["store_id"],
        "qty_median": _num(qty_median),
        "qty_q90": _num(qty_q90),
        "reason": reason,
        "forecast_id": str(need["forecast_id"]),
        "reliability": reliability,
        "proposed_by": proposed_by,
    }
    return actions.propose(run_id=run_id, kind="transfer", payload=payload, rationale=reason)


@observe(name="tool.propose_order")
def propose_order(
    run_id: str, need: dict, qty_median: float, qty_q90: float, reason: str, proposed_by: str
) -> str:
    """qty_* are the need from `signals` minus approved transfers, computed by the caller."""
    if need["reliability"] == "unreliable":
        reason += " Prévision non fiable (unreliable) : quantité à vérifier."
    payload = {
        "kind": "order",
        "item_id": need["item_id"],
        "store_id": need["store_id"],
        "qty_median": _num(qty_median),
        "qty_q90": _num(qty_q90),
        "reason": reason,
        "forecast_id": str(need["forecast_id"]),
        "reliability": need["reliability"],
        "proposed_by": proposed_by,
    }
    return actions.propose(run_id=run_id, kind="order", payload=payload, rationale=reason)


@observe(name="tool.write_report")
def write_report(run_id: str, agent: str, report: dict) -> None:
    db.log_agent_output(
        run_id=run_id, agent=agent, model="report", input="", output=json.dumps(report, default=str)
    )
