"""Chaîne de prévision : sélection SQL, Timestral par lots, backtest, signaux."""

import logging
import os
import time
from datetime import date

import numpy as np
import pandas as pd

from hack import db
from hack.backtest import metrics
from hack.config import settings
from hack.data import select_series
from hack.forecast.batch import chunks, forecast_batch
from hack.forecast.calendar import load_m5_calendar, load_prices, price_enabled
from hack.forecast.model import load_model
from hack.forecast.schema import init_schema
from hack.forecast.signals import (
    DAILY_HORIZON,
    LIVE_DAILY_PREFIXES,
    SEASON_DAYS,
    WEEKLY_HORIZON_DAYS,
    WEEKLY_STEPS,
    days_to_stockout,
    reliability_label,
    signal_kind,
)
from hack.forecast.stock import forecast_stock
from hack.tracing import langfuse, observe

_META = ("series_id", "state_id", "store_id", "cat_id", "dept_id", "item_id")


def _groups(frame: pd.DataFrame) -> list[dict]:
    if frame.empty:
        return []
    groups = []
    for series_id, part in frame.groupby("series_id", sort=True):
        part = part.sort_values("ts")
        row = part.iloc[0]
        groups.append(
            {
                "series_id": series_id,
                "state_id": row.state_id,
                "store_id": row.store_id,
                "cat_id": row.cat_id,
                "dept_id": row.dept_id,
                "item_id": row.item_id,
                "ts": part["ts"].to_numpy(),
                "value": part["value"].to_numpy(dtype=np.float64),
            }
        )
    return groups


def _select(states: list[str] | None, as_of: date, top_n: int, freq: str) -> pd.DataFrame:
    chosen = states or [None]
    frames = [select_series(state, None, as_of, top_n, level="item", freq=freq) for state in chosen]
    frames = [frame for frame in frames if not frame.empty]
    if not frames:
        return pd.DataFrame(columns=list(_META) + ["ts", "value"])
    return pd.concat(frames, ignore_index=True)


def _clear_run(run_id: str) -> None:
    params = {"run_id": run_id}
    for table in ("signals", "forecasts", "backtests"):
        db.client().command(
            f"ALTER TABLE {db.T}.{table} DELETE WHERE run_id = {{run_id:String}}",
            parameters=params,
            settings={"mutations_sync": 2},
        )


def _inventory(as_of: date) -> dict[tuple[str, str], float]:
    """Stock par (magasin, produit) à `as_of`.

    `HACK_STOCK_SOURCE` choisit la source : `inventory` (défaut, table `inventory` du lot data)
    ou `hq` (bases par magasin, vue nationale `hq.v_inventory`). Si `hq` est illisible ou n'a
    aucune ligne à cette date, on retombe sur `inventory` avec un avertissement.
    """
    log = logging.getLogger("hack.forecast")
    source = os.getenv("HACK_STOCK_SOURCE", "inventory").strip().lower() or "inventory"
    if source == "hq":
        try:
            rows = (
                db.client()
                .query(
                    "SELECT store_id, item_id, on_hand FROM hq.v_inventory "
                    "WHERE date = {as_of:Date}",
                    parameters={"as_of": as_of},
                )
                .result_rows
            )
        except Exception as exc:  # noqa: BLE001 - base `hq` absente ou illisible : repli
            rows, why = [], f"hq.v_inventory illisible ({exc})"
        else:
            why = f"aucun stock au {as_of} dans hq.v_inventory"
        if rows:
            return {(store, item): float(on_hand) for store, item, on_hand in rows}
        log.warning("HACK_STOCK_SOURCE=hq : %s, repli sur `inventory`", why)
    elif source != "inventory":
        log.warning("HACK_STOCK_SOURCE=%r inconnu : source `inventory` utilisée", source)
    rows = (
        db.client()
        .query(
            f"""
        SELECT store_id, item_id, on_hand
        FROM {db.T}.inventory FINAL
        WHERE as_of = {{as_of:Date}} AND source = 'synthetic'
        """,
            parameters={"as_of": as_of},
        )
        .result_rows
    )
    return {(store, item): float(on_hand) for store, item, on_hand in rows}


def _split_holdout(group: dict, horizon: int) -> tuple[dict, np.ndarray] | None:
    if len(group["value"]) <= horizon:
        return None
    context = {**group, "ts": group["ts"][:-horizon], "value": group["value"][:-horizon]}
    return context, group["value"][-horizon:]


def _score_backtests(
    run_id: str, model_name: str, scored: list[tuple[dict, np.ndarray, dict]]
) -> tuple[dict, dict[str, str]]:
    """scored : (contexte, réel, résumé de prévision). Écrit timestral et le naïf 7 jours."""
    rows = []
    labels: dict[str, str] = {}
    mases, coverages, wqls, naive_mases = [], [], [], []
    for context, actual, summary in scored:
        q = summary["quantiles"]
        levels = summary["levels"]
        history = np.asarray(context["value"], dtype=np.float64)
        got = metrics(actual, summary["median"], history, SEASON_DAYS, q, levels)
        naive_path = np.resize(history[-SEASON_DAYS:], len(actual))
        naive = metrics(actual, naive_path, history, SEASON_DAYS)
        cutoff = summary["context_end"]
        for name, scores in ((model_name, got), ("seasonal_naive", naive)):
            rows.append(
                {
                    "backtest_id": db.new_id(),
                    "run_id": run_id,
                    "series_id": context["series_id"],
                    "model_name": name,
                    "cutoff": cutoff,
                    "horizon": DAILY_HORIZON,
                    **scores,
                    "created_at": db.now(),
                    "trace_id": "",
                }
            )
        mases.append(got["mase"])
        coverages.append(got["coverage_80"])
        wqls.append(got["wql"])
        naive_mases.append(naive["mase"])
        labels[context["series_id"]] = reliability_label(got["mase"], got["coverage_80"])
    db.insert_rows("backtests", rows)

    def _mean(values: list[float]) -> float:
        finite = [v for v in values if np.isfinite(v)]
        return float(np.mean(finite)) if finite else float("nan")

    summary = {
        "mase": _mean(mases),
        "wql": _mean(wqls),
        "coverage_80": _mean(coverages),
        "n_series": len(scored),
        "seasonal_naive_mase": _mean(naive_mases),
    }
    # Scores Langfuse : postés une seule fois, par le moteur (api/engine.py).
    return summary, labels


def _adjust_live(live: list[dict], daily: list[dict], scored: list) -> None:
    """Corrections optionnelles (HACK_NAIVE_FALLBACK, HACK_CALIBRATE), désactivées par défaut.

    Modifie en mémoire les prévisions live utilisées par les signaux ; la table
    `forecasts`, déjà écrite, n'est pas réécrite.
    """
    from hack.forecast import adjust

    log = logging.getLogger("hack.forecast")
    if adjust.naive_fallback_enabled():
        history = {g["series_id"]: np.asarray(g["value"], dtype=np.float64) for g in daily}
        losers = set()
        for context, actual, summary in scored:
            hist = np.asarray(context["value"], dtype=np.float64)
            got = metrics(actual, summary["median"], hist, SEASON_DAYS)["mase"]
            naive_path = np.resize(hist[-SEASON_DAYS:], len(actual))
            naive = metrics(actual, naive_path, hist, SEASON_DAYS)["mase"]
            if adjust.naive_wins(got, naive):
                losers.add(context["series_id"])
        for item in live:
            if item["series_id"] in losers and item["series_id"] in history:
                q, med = adjust.naive_fallback(
                    item["quantiles"], item["median"], history[item["series_id"]], SEASON_DAYS
                )
                item.update(quantiles=q, median=med, q90=q[:, item["levels"].index(0.9)])
                log.info("%s : %s", item["series_id"], adjust.FALLBACK_NAME)
    if adjust.calibrate_enabled() and scored:
        levels = list(scored[0][2]["levels"])
        factors = adjust.calibration_by_category(
            [c.get("cat_id", "") for c, _, _ in scored],
            [a for _, a, _ in scored],
            [s["quantiles"] for _, _, s in scored],
            levels,
        )
        log.info("HACK_CALIBRATE : k par catégorie %s", factors)
        for item in live:
            k = factors.get(item.get("cat_id", ""))
            if k is None:
                continue
            lv = list(item["levels"])
            q = adjust.scale_quantiles(item["quantiles"], lv.index(0.5), k)
            item.update(quantiles=q, q90=q[:, lv.index(0.9)])


def _signals(
    run_id: str,
    as_of: date,
    live: list[dict],
    labels: dict[str, str],
) -> dict[str, int]:
    stock = _inventory(as_of)
    counts = {"need": 0, "surplus": 0, "ok": 0}
    rows = []
    for item in live:
        on_hand = stock.get((item["store_id"], item["item_id"]), 0.0)
        demand_median = float(np.sum(item["median"]))
        demand_q90 = float(np.sum(item["q90"]))
        gap_median = on_hand - demand_median
        kind = signal_kind(gap_median)
        counts[kind] += 1
        rows.append(
            {
                "run_id": run_id,
                "state_id": item["state_id"],
                "store_id": item["store_id"],
                "cat_id": item["cat_id"],
                "item_id": item["item_id"],
                "series_id": item["series_id"],
                "horizon_days": DAILY_HORIZON,
                "demand_median": demand_median,
                "demand_q90": demand_q90,
                "on_hand": on_hand,
                "gap_median": gap_median,
                "gap_q90": on_hand - demand_q90,
                "kind": kind,
                "days_to_stockout": days_to_stockout(on_hand, item["median"]),
                "reliability": labels.get(item["series_id"], "unreliable"),
                "forecast_id": item["forecast_id"],
                "created_at": db.now(),
            }
        )
    db.insert_rows("signals", rows)
    return counts


def _forecast_all(groups: list[dict], horizon: int, batch_size: int, **kwargs) -> list[dict]:
    out: list[dict] = []
    for batch in chunks(groups, batch_size):
        out.extend(forecast_batch(list(batch), horizon, **kwargs))
    return out


def _disconnected(exc: BaseException) -> bool:
    text = str(exc).lower()
    return any(
        piece in text
        for piece in (
            "connection refused",
            "failed to establish",
            "name or service not known",
            "temporary failure in name resolution",
            "network is unreachable",
        )
    )


def _demand(
    run_id: str,
    as_of: date,
    states: list[str] | None = None,
    top_n: int = 50,
    *,
    forecaster=None,
    batch_size: int = 16,
    model_name: str | None = None,
) -> dict:
    """Demande Timestral, backtest et signaux dans la base partagée."""
    model_name = model_name or settings.timestral_model
    model = forecaster if forecaster is not None else load_model(model_name)
    started = time.perf_counter()
    init_schema()
    _clear_run(run_id)
    calendar = load_m5_calendar()

    daily = _groups(_select(states, as_of, top_n, "D"))
    # Prix optionnel (HACK_PRICE_COVARIATE=1) : une requête, jours <= as_of.
    prices = load_prices(daily, as_of) if price_enabled() else None
    forecast_started = time.perf_counter()
    live = _forecast_all(
        daily,
        DAILY_HORIZON,
        batch_size,
        run_id=run_id,
        model=model,
        model_name=model_name,
        purpose="live",
        freq="D",
        prefixes=LIVE_DAILY_PREFIXES,
        calendar=calendar,
        prices=prices,
    )
    forecast_s = time.perf_counter() - forecast_started

    contexts = []
    actuals = []
    for group in daily:
        split = _split_holdout(group, DAILY_HORIZON)
        if split is None:
            continue
        context, actual = split
        contexts.append(context)
        actuals.append(actual)
    backcast = _forecast_all(
        contexts,
        DAILY_HORIZON,
        batch_size,
        run_id=run_id,
        model=model,
        model_name=model_name,
        purpose="backtest",
        freq="D",
        calendar=calendar,
        prices=prices,
    )
    by_id = {item["series_id"]: item for item in backcast}
    scored = [
        (context, actual, by_id[context["series_id"]])
        for context, actual in zip(contexts, actuals, strict=True)
        if context["series_id"] in by_id
    ]
    backtest, labels = _score_backtests(run_id, model_name, scored)
    _adjust_live(live, daily, scored)  # sans effet si les deux variables sont absentes
    counts = _signals(run_id, as_of, live, labels)

    weekly = _groups(_select(states, as_of, top_n, "W"))
    _forecast_all(
        weekly,
        WEEKLY_STEPS,
        batch_size,
        run_id=run_id,
        model=model,
        model_name=model_name,
        purpose="live",
        freq="7D",
        calendar=calendar,
        prices=prices,
    )

    result = {
        "run_id": run_id,
        "as_of": as_of.isoformat(),
        "n_series_daily": len(daily),
        "n_series_weekly": len(weekly),
        "forecast_s": forecast_s,
        "elapsed_s": time.perf_counter() - started,
        "backtest": backtest,
        "signals": counts,
        "horizon_days": DAILY_HORIZON,
        "weekly_horizon_days": WEEKLY_HORIZON_DAYS,
    }
    langfuse.update_current_span(output=result)
    return result


@observe(name="forecast.run")
def run(
    run_id: str,
    as_of: date,
    states: list[str] | None = None,
    top_n: int = 50,
    *,
    forecaster=None,
    batch_size: int = 16,
    model_name: str | None = None,
    store_ids: list[str] | None = None,
) -> dict:
    """Prévoit la demande (base partagée) et le stock dans chaque base magasin.

    Le stock est la série `inventory.on_hand`. Quatre fenêtres après `as_of` :
    lendemain, 7 jours, 28 jours, 91 jours (13 pas hebdomadaires). Elles sont
    ajoutées dans `store_<magasin>.pred_h1`, `pred_h7`, `pred_h28`, `pred_h91`,
    datées par `predicted_at`. Rien n'est effacé. `store_ids` limite les magasins
    (un seul magasin pour un essai court).
    """
    model_name = model_name or settings.timestral_model
    load_error = None
    model = forecaster
    if model is None:
        try:
            model = load_model(model_name)
        except Exception as exc:  # noqa: BLE001 - un poids absent ne doit pas empêcher les tables
            load_error = type(exc).__name__
    result = None
    shared = "ok" if model is not None else "model_unavailable"
    if model is not None:
        try:
            result = _demand(
                run_id,
                as_of,
                states,
                top_n,
                forecaster=model,
                batch_size=batch_size,
                model_name=model_name,
            )
        except Exception as exc:
            if not _disconnected(exc):
                raise
            shared = "clickhouse_unreachable"
    stock = None
    if not settings.ch_database.startswith("hackathon_test"):
        stock = forecast_stock(
            run_id,
            as_of,
            states=states,
            store_ids=store_ids,
            top_n=top_n,
            model=model,
            model_name=model_name,
            batch_size=batch_size,
        )
    if result is None:
        return {
            "run_id": run_id,
            "as_of": as_of.isoformat(),
            "shared": shared,
            "model_error": load_error,
            "stock": stock,
        }
    result["stock"] = stock
    langfuse.update_current_span(output=result)
    return result
