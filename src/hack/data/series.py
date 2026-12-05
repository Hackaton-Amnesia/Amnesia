"""Sélection des séries en SQL, sans jamais rien renvoyer après `as_of`."""

from datetime import UTC, date, datetime

import pandas as pd

from hack import db
from hack.data.inventory import day_bounds, window_sales_sql
from hack.tracing import langfuse, observe

COLUMNS = ["series_id", "state_id", "store_id", "cat_id", "dept_id", "item_id", "ts", "value"]


@observe(name="data.select_series")
def select_series(
    state: str | None,
    cat: str | None,
    as_of: date,
    top_n: int = 50,
    *,
    level: str = "item",
    freq: str = "D",
    rank_days: int = 28,
    history_days: int | None = None,
) -> pd.DataFrame:
    """Les séries d'un État et d'une catégorie, jusqu'à `as_of` inclus. Format long.

    - `level='item'` : les `top_n` produits les plus vendus de **chaque État et catégorie**
      (ventes additionnées sur les magasins de l'État) sur les `rank_days` jours finissant à
      `as_of` ; le classement ne regarde pas le futur non plus. Les **mêmes produits** sont
      renvoyés pour tous les magasins de l'État : un transfert n'est proposable que si le
      magasin donneur a lui aussi une prévision. `top_n` × magasins de l'État séries par
      catégorie.
    - `level='dept'` : les séries rayon × magasin de la vue `series_dept_store` ; `top_n` ignoré.
    - `freq='W'` : semaines de 7 jours qui finissent exactement à `as_of` (seules les semaines
      complètes sont gardées) ; `ts` est le dernier jour de la semaine. `freq='D'` : quotidien.
    - `state` ou `cat` à `None` : pas de filtre.

    Colonnes : series_id, state_id, store_id, cat_id, dept_id, item_id, ts (UTC), value.
    """
    if level not in {"item", "dept"}:
        raise ValueError("level vaut 'item' ou 'dept'")
    if freq not in {"D", "W"}:
        raise ValueError("freq vaut 'D' ou 'W'")

    _, hi = day_bounds(as_of, 1)
    rank_lo, _ = day_bounds(as_of, rank_days)
    lo = day_bounds(as_of, history_days)[0] if history_days else datetime(1970, 1, 1, tzinfo=UTC)
    params = {
        "state": state or "",
        "cat": cat or "",
        "as_of": as_of,
        "lo": lo,
        "hi": hi,
        "rank_lo": rank_lo,
        "top_n": int(top_n),
    }
    meta_filter = """
        ({state:String} = '' OR state_id = {state:String})
        AND ({cat:String} = '' OR cat_id = {cat:String})"""
    time_filter = "ts >= {lo:DateTime64(3, 'UTC')} AND ts < {hi:DateTime64(3, 'UTC')}"

    if level == "item":
        daily = f"""
            SELECT r.series_id AS series_id, m.state_id AS state_id, m.store_id AS store_id,
                   m.cat_id AS cat_id, m.dept_id AS dept_id, m.item_id AS item_id,
                   r.ts AS ts, r.value AS value
            FROM {db.T}.raw_series AS r FINAL
            INNER JOIN (
                SELECT series_id, state_id, store_id, cat_id, dept_id, item_id
                FROM {db.T}.series_meta FINAL
                WHERE level = 'item' AND {meta_filter} AND (state_id, item_id) IN (
                    SELECT state_id, item_id FROM (
                        SELECT m2.state_id AS state_id, m2.cat_id AS cat_id,
                               m2.item_id AS item_id, sum(r2.value) AS units
                        FROM ({window_sales_sql("rank_lo", "hi")}) AS r2
                        INNER JOIN (
                            SELECT series_id, state_id, cat_id, item_id
                            FROM {db.T}.series_meta FINAL
                            WHERE level = 'item' AND {meta_filter}
                        ) AS m2 ON m2.series_id = r2.series_id
                        GROUP BY state_id, cat_id, item_id
                        ORDER BY units DESC, item_id
                        LIMIT {{top_n:UInt32}} BY state_id, cat_id
                    )
                )
            ) AS m ON m.series_id = r.series_id
            WHERE r.source = 'm5' AND r.{time_filter}
        """
    else:
        daily = f"""
            SELECT series_id, state_id, store_id, cat_id, dept_id, '' AS item_id, ts, value
            FROM {db.T}.series_dept_store
            WHERE {meta_filter} AND {time_filter}
        """

    if freq == "D":
        sql = f"SELECT * FROM ({daily}) ORDER BY series_id, ts"
    else:
        # Semaine k = jours (as_of - 7k - 6 .. as_of - 7k). ts = dernier jour de la semaine.
        sql = f"""
            SELECT series_id, any(state_id) AS state_id, any(store_id) AS store_id,
                   any(cat_id) AS cat_id, any(dept_id) AS dept_id, any(item_id) AS item_id,
                   toDateTime64({{as_of:Date}}, 3, 'UTC') - toIntervalDay(7 * k) AS ts,
                   sum(value) AS value
            FROM (
                SELECT *, intDiv(dateDiff('day', toDate(ts), {{as_of:Date}}), 7) AS k
                FROM ({daily})
            )
            GROUP BY series_id, k
            HAVING count() = 7
            ORDER BY series_id, ts
        """

    df = db.client().query_df(sql, parameters=params)
    if df.empty:
        df = pd.DataFrame(columns=COLUMNS)
    df = df[COLUMNS]
    df["ts"] = pd.to_datetime(df["ts"], utc=True)
    langfuse.update_current_span(
        input={
            "state": state,
            "cat": cat,
            "as_of": str(as_of),
            "top_n": top_n,
            "level": level,
            "freq": freq,
        },
        output={"series": int(df["series_id"].nunique()), "rows": len(df)},
    )
    return df


def as_of_bounds() -> tuple[date, date]:
    """Premier et dernier jour de ventes chargés (pour choisir un `as_of` valide)."""
    lo, hi = (
        db.client()
        .query(
            f"SELECT toDate(min(ts)), toDate(max(ts)) FROM {db.T}.raw_series WHERE source = 'm5'"
        )
        .result_rows[0]
    )
    return lo, hi


__all__ = ["COLUMNS", "as_of_bounds", "select_series"]
