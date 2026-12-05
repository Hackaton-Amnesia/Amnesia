"""Prévision du stock à partir de la série `inventory.on_hand` de chaque magasin.

`inventory` est une série quotidienne (une ligne par jour et par produit, trou = jour
absent). Timestral prévoit cette série. Les ventes du même produit sont prévues à part,
pour remplir `demand_*` à côté de `on_hand_*`. On n'ajoute pas un clip : Timestral
ramène déjà à 0 une série dont l'historique observé est positif, comme pour la demande.

Les covariables connues restent les trois canaux calendrier déjà branchés. Les
commandes ouvertes ne sont pas injectées : ce canal n'existe pas dans l'appel modèle.
"""

import re
from datetime import date, datetime

import numpy as np
import pandas as pd

from hack import db
from hack.config import settings
from hack.forecast.batch import _future_index, _matrix, _quantiles, chunks
from hack.forecast.calendar import known_covariates, load_m5_calendar
from hack.forecast.link import store_client
from hack.forecast.model import size_of
from hack.forecast.signals import WEEKLY_STEPS
from hack.forecast.stores import (
    append_stock_rows,
    ensure_prediction_tables,
    horizon_days_for,
    selected_stores,
)
from hack.tracing import langfuse, observe

_ITEM = re.compile(r"^[A-Za-z0-9_]+$")
_LEVELS = (0.1, 0.5, 0.9)


def daily_on_hand(dates, values, as_of: date) -> pd.Series:
    """Niveau quotidien jusqu'à `as_of` inclus. Un jour sans ligne est NaN, pas un zéro.

    Rien après `as_of` n'entre dans le contexte.
    """
    stamps = pd.to_datetime(pd.Series(list(dates)), utc=True).dt.normalize()
    observed = np.asarray(list(values), dtype=np.float64)
    if len(stamps) != len(observed):
        raise ValueError("dates et valeurs n'ont pas la même longueur")
    end = pd.Timestamp(as_of, tz="UTC")
    keep = stamps <= end
    stamps = stamps[keep]
    observed = observed[keep.to_numpy()]
    if len(stamps) == 0:
        return pd.Series(dtype=np.float64)
    series = pd.Series(observed, index=stamps).groupby(level=0).last()
    index = pd.date_range(series.index.min(), end, freq="D", tz="UTC")
    return series.reindex(index)


def weekly_on_hand(daily: pd.Series, as_of: date) -> pd.Series:
    """Stock en fin de semaine (le niveau du dernier jour), pas la somme des sept jours."""
    if daily.empty:
        return daily
    end = pd.Timestamp(as_of, tz="UTC")
    first = daily.index.min()
    ends: list[pd.Timestamp] = []
    cursor = end
    while cursor >= first:
        ends.append(cursor)
        cursor = cursor - pd.Timedelta(days=7)
    ends.reverse()
    return daily.reindex(pd.DatetimeIndex(ends))


def daily_units(dates, units, index: pd.DatetimeIndex) -> pd.Series:
    """Ventes alignées sur le calendrier du stock. Un jour sans ligne de vente vaut 0."""
    if len(index) == 0:
        return pd.Series(dtype=np.float64)
    stamps = pd.to_datetime(pd.Series(list(dates)), utc=True).dt.normalize()
    observed = np.asarray(list(units), dtype=np.float64)
    if len(stamps) == 0:
        return pd.Series(0.0, index=index, dtype=np.float64)
    end = index.max()
    keep = stamps <= end
    series = pd.Series(observed[keep.to_numpy()], index=stamps[keep]).groupby(level=0).sum()
    return series.reindex(index, fill_value=0.0)


def weekly_units(daily: pd.Series, week_ends: pd.DatetimeIndex) -> pd.Series:
    """Somme des ventes sur les sept jours qui finissent à chaque pas."""
    totals = []
    for end in week_ends:
        window = pd.date_range(end - pd.Timedelta(days=6), end, freq="D", tz="UTC")
        totals.append(float(daily.reindex(window, fill_value=0.0).sum()))
    return pd.Series(totals, index=week_ends, dtype=np.float64)


def build_prediction_rows(
    *,
    meta: dict,
    future: pd.DatetimeIndex,
    on_hand_median: np.ndarray,
    on_hand_q10: np.ndarray,
    on_hand_q90: np.ndarray,
    demand_median: np.ndarray,
    demand_q10: np.ndarray,
    demand_q90: np.ndarray,
    lengths: tuple[int, ...],
    freq: str,
    run_id: str,
    model_name: str,
    model_size: str,
    predicted_at: datetime,
    new_id,
) -> list[dict]:
    """Une ligne par pas et par horizon. `on_hand_*` est le stock, `demand_*` les ventes."""
    rows: list[dict] = []
    for length in lengths:
        if length > len(future):
            raise ValueError(f"horizon {length} plus long que l'index futur")
        forecast_id = new_id()
        horizon_days = horizon_days_for(freq, length)
        for step in range(length):
            when = pd.Timestamp(future[step])
            if when.tzinfo is None:
                when = when.tz_localize("UTC")
            rows.append(
                {
                    "run_id": run_id,
                    "series_id": meta["series_id"],
                    "item_id": meta["item_id"],
                    "cat_id": meta.get("cat_id", ""),
                    "dept_id": meta.get("dept_id", ""),
                    "state_id": meta.get("state_id", ""),
                    "store_id": meta["store_id"],
                    "horizon_days": horizon_days,
                    "step": step + 1,
                    "ts": when.tz_convert("UTC").to_pydatetime(),
                    "on_hand_median": float(on_hand_median[step]),
                    "on_hand_q10": float(on_hand_q10[step]),
                    "on_hand_q90": float(on_hand_q90[step]),
                    "demand_median": float(demand_median[step]),
                    "demand_q10": float(demand_q10[step]),
                    "demand_q90": float(demand_q90[step]),
                    "forecast_id": forecast_id,
                    "model_name": model_name,
                    "model_size": model_size,
                    "purpose": "live",
                    "predicted_at": predicted_at,
                }
            )
    return rows


def _finite(series: pd.Series) -> bool:
    return bool(series.notna().any())


def _group(meta: dict, series: pd.Series) -> dict:
    return {
        **meta,
        "ts": series.index.to_numpy(),
        "value": series.to_numpy(dtype=np.float64),
    }


@observe(name="forecast.stock_batch", capture_input=False, capture_output=False)
def _predict_batch(
    model,
    batch: list[dict],
    horizon: int,
    freq: str,
    calendar,
    *,
    target: str = "",
    model_name: str = "",
    run_id: str = "",
) -> tuple[np.ndarray, list[float]]:
    """Un appel Timestral, un span Langfuse (AGENTS.md §4). Même appel que la demande.

    La trace reçoit les identifiants des séries, pas les matrices de valeurs. `target` dit
    ce qui est prévu : `on_hand` (le stock) ou `demand` (les ventes du même produit).
    """
    matrix = _matrix([np.asarray(group["value"], dtype=np.float64) for group in batch])
    known = known_covariates(batch, horizon, freq, calendar)
    predict = getattr(model, "forecast", model)
    forecast = predict(matrix, prediction_length=horizon, known_covariates=known)
    quantiles, levels = _quantiles(forecast, horizon)
    langfuse.update_current_span(
        input={
            "target": target,
            "series_ids": [group["series_id"] for group in batch],
            "horizon": horizon,
            "freq": freq,
            "context_length": int(matrix.shape[1]),
            "model": model_name,
        },
        output={"n_series": len(batch), "quantile_levels": list(_LEVELS)},
        metadata={"run_id": run_id, "purpose": "stock"},
    )
    return quantiles, levels


def _forecast_quantiles(
    model,
    groups: list[dict],
    horizon: int,
    freq: str,
    calendar,
    batch_size: int,
    **trace,
) -> dict:
    """Quantiles Timestral par `series_id`. `trace` : target, model_name, run_id du span."""
    found: dict[str, dict[str, np.ndarray]] = {}
    if not groups or model is None:
        return found
    for batch in chunks(groups, batch_size):
        quantiles, levels = _predict_batch(model, list(batch), horizon, freq, calendar, **trace)
        i10, i50, i90 = (levels.index(level) for level in _LEVELS)
        for i, group in enumerate(batch):
            found[group["series_id"]] = {
                "median": quantiles[i, :, i50],
                "q10": quantiles[i, :, i10],
                "q90": quantiles[i, :, i90],
            }
    return found


def _sql_item(item_id: str) -> str:
    if _ITEM.fullmatch(item_id) is None:
        raise ValueError(f"item_id inattendu : {item_id!r}")
    return f"'{item_id}'"


def _sql_date(day: date) -> str:
    return f"toDate('{day.isoformat()}')"


def _top_items(client, database: str, as_of: date, top_n: int) -> list[str]:
    start = as_of.fromordinal(as_of.toordinal() - 28)
    rows = client.query(
        f"""
        SELECT item_id
        FROM {database}.sales
        WHERE date <= {_sql_date(as_of)} AND date > {_sql_date(start)}
        GROUP BY item_id
        ORDER BY sum(units) DESC, item_id
        LIMIT {int(top_n)}
        """
    )
    return [row["item_id"] for row in rows if _ITEM.fullmatch(str(row["item_id"]))]


def _frame(client, sql: str) -> pd.DataFrame:
    rows = client.query(sql)
    return pd.DataFrame(rows)


def _load_store(client, store_id: str, as_of: date, top_n: int) -> list[dict]:
    """Contexte stock et demande pour les `top_n` produits du magasin."""
    from hack.forecast.stores import store_database

    database = store_database(store_id)
    items = _top_items(client, database, as_of, top_n)
    if not items:
        return []
    listed = ", ".join(_sql_item(item) for item in items)
    # `prefer_column_name_to_alias` : sans ce réglage, l'alias `date` (du texte) masque la colonne
    # `date` dans le WHERE, et ClickHouse refuse de comparer du texte à une date (code 386).
    inventory = _frame(
        client,
        f"""
        SELECT toString(date) AS date, item_id, toFloat64(on_hand) AS on_hand
        FROM {database}.inventory
        WHERE item_id IN ({listed}) AND date <= {_sql_date(as_of)}
        SETTINGS prefer_column_name_to_alias = 1
        """,
    )
    sales = _frame(
        client,
        f"""
        SELECT toString(date) AS date, item_id, toFloat64(units) AS units
        FROM {database}.sales
        WHERE item_id IN ({listed}) AND date <= {_sql_date(as_of)}
        SETTINGS prefer_column_name_to_alias = 1
        """,
    )
    catalog = _frame(
        client,
        f"""
        SELECT item_id, cat_id, dept_id
        FROM {database}.catalog
        WHERE item_id IN ({listed})
        """,
    )
    meta = catalog.set_index("item_id").to_dict(orient="index") if not catalog.empty else {}
    state_id = store_id.split("_", 1)[0]
    loaded = []
    for item_id in items:
        stock_rows = (
            inventory[inventory["item_id"] == item_id] if not inventory.empty else inventory
        )
        sale_rows = sales[sales["item_id"] == item_id] if not sales.empty else sales
        on_hand = daily_on_hand(
            stock_rows["date"] if not stock_rows.empty else [],
            stock_rows["on_hand"] if not stock_rows.empty else [],
            as_of,
        )
        if not _finite(on_hand):
            continue
        demand = daily_units(
            sale_rows["date"] if not sale_rows.empty else [],
            sale_rows["units"] if not sale_rows.empty else [],
            on_hand.index,
        )
        info = meta.get(item_id, {})
        loaded.append(
            {
                "series_id": f"{item_id}_{store_id}",
                "item_id": item_id,
                "cat_id": str(info.get("cat_id", "")),
                "dept_id": str(info.get("dept_id", "")),
                "state_id": state_id,
                "store_id": store_id,
                "on_hand": on_hand,
                "demand": demand,
            }
        )
    return loaded


def _rows_for(
    prepared: list[dict],
    *,
    freq: str,
    lengths: tuple[int, ...],
    as_of: date,
    model,
    calendar,
    batch_size: int,
    run_id: str,
    model_name: str,
    model_size: str,
    predicted_at: datetime,
) -> list[dict]:
    horizon = max(lengths)
    stock_groups = []
    demand_groups = []
    by_id = {}
    keys = ("series_id", "item_id", "cat_id", "dept_id", "state_id", "store_id")
    for item in prepared:
        on_hand = item["on_hand"] if freq in {"D", "1D"} else weekly_on_hand(item["on_hand"], as_of)
        if not _finite(on_hand):
            continue
        demand = (
            item["demand"] if freq in {"D", "1D"} else weekly_units(item["demand"], on_hand.index)
        )
        meta = {key: item[key] for key in keys}
        stock_groups.append(_group(meta, on_hand))
        demand_groups.append(_group(meta, demand))
        by_id[item["series_id"]] = (meta, on_hand)
    traced = {"model_name": model_name, "run_id": run_id}
    stock_q = _forecast_quantiles(
        model, stock_groups, horizon, freq, calendar, batch_size, target="on_hand", **traced
    )
    demand_q = _forecast_quantiles(
        model, demand_groups, horizon, freq, calendar, batch_size, target="demand", **traced
    )
    rows: list[dict] = []
    for series_id, (meta, on_hand) in by_id.items():
        if series_id not in stock_q or series_id not in demand_q:
            continue
        future = _future_index(
            pd.Timestamp(on_hand.index[-1]), horizon, "D" if freq in {"D", "1D"} else "7D"
        )
        stock = stock_q[series_id]
        demand = demand_q[series_id]
        rows.extend(
            build_prediction_rows(
                meta=meta,
                future=future,
                on_hand_median=stock["median"],
                on_hand_q10=stock["q10"],
                on_hand_q90=stock["q90"],
                demand_median=demand["median"],
                demand_q10=demand["q10"],
                demand_q90=demand["q90"],
                lengths=lengths,
                freq=freq,
                run_id=run_id,
                model_name=model_name,
                model_size=model_size,
                predicted_at=predicted_at,
                new_id=db.new_id,
            )
        )
    return rows


def forecast_stock(
    run_id: str,
    as_of: date,
    *,
    states: list[str] | None = None,
    store_ids: list[str] | None = None,
    top_n: int = 1,
    model=None,
    model_name: str | None = None,
    batch_size: int = 8,
    client=None,
) -> dict:
    """Crée `pred_h*` dans chaque base magasin et y ajoute la prévision de stock.

    `top_n` est le nombre de produits du magasin (les plus vendus sur 28 jours).
    Sans modèle, les tables sont quand même créées et aucune ligne n'est ajoutée.
    """
    if top_n < 1:
        raise ValueError(f"top_n doit être >= 1, reçu {top_n}")
    model_name = model_name or settings.timestral_model
    sql = client or store_client()
    stores = selected_stores(states, store_ids)
    ready = ensure_prediction_tables(sql, stores)
    if model is None:
        return {
            "tables": ready,
            "rows": 0,
            "stores": [],
            "model_loaded": False,
        }
    calendar = None
    try:
        calendar = load_m5_calendar()
    except Exception:  # noqa: BLE001 - le calendrier manquant ne bloque pas le stock
        calendar = None
    predicted_at = db.now()
    model_size = size_of(model_name)
    written: list[dict] = []
    total = 0
    for store_id in stores:
        prepared = _load_store(sql, store_id, as_of, top_n)
        shared = {
            "as_of": as_of,
            "model": model,
            "calendar": calendar,
            "batch_size": batch_size,
            "run_id": run_id,
            "model_name": model_name,
            "model_size": model_size,
            "predicted_at": predicted_at,
        }
        rows = _rows_for(prepared, freq="D", lengths=(1, 7, 28), **shared)
        rows.extend(_rows_for(prepared, freq="7D", lengths=(WEEKLY_STEPS,), **shared))
        counts = append_stock_rows(rows, sql)
        total += len(rows)
        written.append(
            {
                "store_id": store_id,
                "series": [item["series_id"] for item in prepared],
                "rows": len(rows),
                "tables": counts,
            }
        )
    return {
        "tables": ready,
        "rows": total,
        "stores": written,
        "model_loaded": True,
        "predicted_at": predicted_at.isoformat(),
    }
