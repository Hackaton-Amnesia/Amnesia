"""Agent tools (AGENTS.md §4). Every quantity is read from ClickHouse, never from the model."""

import json
from itertools import pairwise

from hack import actions, db
from hack.config import settings
from hack.tracing import observe

TABLES = {"signals", "forecasts", "backtests", "actions", "agent_outputs"}
SAFETY_STOCK_DAYS = 7  # days of median demand kept at the source store of a transfer

# Niveau de service cible par catégorie (valeurs de l'issue #20) : choix métier, à confirmer.
SERVICE_LEVELS = {"FOODS": 0.98, "HOUSEHOLD": 0.95, "HOBBIES": 0.90}
CATEGORY_LABELS = {"FOODS": "l'alimentaire", "HOUSEHOLD": "la maison", "HOBBIES": "les loisirs"}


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


def quantile_at(levels: list[float], values: list[float], level: float) -> float:
    """Quantile interpolé linéairement entre deux niveaux ; hors plage, le niveau extrême."""
    pts = sorted(zip(levels, values, strict=True))
    if level <= pts[0][0]:
        return pts[0][1]
    if level >= pts[-1][0]:
        return pts[-1][1]
    for (l0, v0), (l1, v1) in pairwise(pts):
        if l0 <= level <= l1:
            return v0 if l1 == l0 else v0 + (v1 - v0) * (level - l0) / (l1 - l0)
    raise AssertionError("unreachable")


def demand_at_level(rows: list[dict], level: float) -> float:
    """Demande sur l'horizon au niveau `level` : somme des quantiles journaliers interpolés.

    Sommer les quantiles journaliers n'est qu'une approximation du quantile de la demande
    totale (elle le surestime : c'est prudent) ; `demand_q90` est déjà calculé ainsi.
    """
    return sum(quantile_at(r["quantile_levels"], r["quantiles"], level) for r in rows)


def _service_level(run_id: str, need: dict, transferred: float) -> tuple[float, float] | None:
    """(niveau cible, quantité brute) lus dans les quantiles Timestral ; None si indisponible."""
    level = SERVICE_LEVELS.get(need.get("cat_id"))
    horizon = need.get("horizon_days")
    if level is None or not horizon or not need.get("forecast_id"):
        return None
    rows = query_rows("forecasts", run_id=run_id, forecast_id=str(need["forecast_id"]))
    steps = {r["step"]: r for r in rows if r.get("purpose", "live") == "live"}
    if sorted(steps) != list(range(1, horizon + 1)):
        return None  # prévision live absente ou incomplète : pas de niveau de service
    return level, demand_at_level(list(steps.values()), level) - need["on_hand"] - transferred


@observe(name="tool.propose_transfer")
def propose_transfer(run_id: str, need: dict, source: dict, reason: str, proposed_by: str) -> str:
    """Quantities: the destination's need at the median and at q90, both capped by what the
    source can spare at its own median demand; prudent cap on unreliable signals.

    The source cap is the same for both figures. Capping q90 by the source's q90 surplus
    (on_hand − demand_q90) gave 0 whenever the source could not cover its own worst case, and
    showed a q90 below the median.
    """
    spare_at_source = source["gap_median"]
    qty_median = min(-need["gap_median"], spare_at_source)
    qty_q90 = max(min(-need["gap_q90"], spare_at_source), qty_median)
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
    run_id: str,
    need: dict,
    qty_median: float,
    qty_q90: float,
    reason: str,
    proposed_by: str,
    transferred: float = 0.0,
) -> str:
    """qty_* are the need from `signals` minus approved transfers, computed by the caller.

    `transferred` : unités déjà couvertes par des transferts approuvés, retirées de
    `qty_service_level`. Niveau de service et quantité sont calculés ici, jamais par le LLM.
    """
    if need["reliability"] == "unreliable":
        reason += " Prévision non fiable (unreliable) : quantité à vérifier."
    sl = _service_level(run_id, need, transferred)
    if sl:
        level, qty_sl = sl[0], _num(max(sl[1], qty_median))
        qty_txt = f"{qty_sl:,}".replace(",", " ")
        reason += (
            f" Commander {qty_txt} unités couvre {round(level * 100)} % des cas "
            f"(niveau de service cible de {CATEGORY_LABELS[need['cat_id']]})."
        )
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
    if sl:
        payload |= {"service_level": level, "qty_service_level": qty_sl}
    return actions.propose(run_id=run_id, kind="order", payload=payload, rationale=reason)


@observe(name="tool.write_report")
def write_report(run_id: str, agent: str, report: dict) -> None:
    db.log_agent_output(
        run_id=run_id, agent=agent, model="report", input="", output=json.dumps(report, default=str)
    )
