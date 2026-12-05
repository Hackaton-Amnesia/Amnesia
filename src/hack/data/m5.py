"""Chargement de Walmart M5 dans ClickHouse, et sa hiérarchie (`series_meta`)."""

import re

from hack import db
from hack.config import ROOT
from hack.tracing import langfuse, observe

M5_URL = (
    "https://huggingface.co/datasets/autogluon/chronos_datasets/resolve/main/"
    "m5/train-00000-of-00001.parquet"
)

# Le produit complet se lit dans l'id de la série : FOODS_3_090_CA_3 -> FOODS_3_090.
# On ne dépend pas de la colonne `item_id` de la source (qui vaut seulement `090`).
_ITEM_OF_ID = "arrayStringConcat(arraySlice(splitByChar('_', id), 1, 3), '_')"
_CAT_OF_ID = "splitByChar('_', id)[1]"
# Une série produit × magasin M5. Les autres ids de `raw_series` (agrégats d'autres essais,
# autres sources) sont ignorés.
ITEM_SERIES_RE = "^(FOODS|HOBBIES|HOUSEHOLD)_[0-9]+_[0-9]+_(CA|TX|WI)_[0-9]+$"


def _statements(path: str) -> list[str]:
    sql = (ROOT / path).read_text().replace("{db}", db.T)
    # Retire les commentaires `--` (lignes entières et fins de ligne) avant de couper sur `;`.
    lines = [
        re.sub(r"\s+--.*$", "", ln) for ln in sql.splitlines() if not ln.strip().startswith("--")
    ]
    return [s for s in "\n".join(lines).split(";") if s.strip()]


def init_schema() -> None:
    """Crée `series_meta`, `inventory` et les vues du lot (après `db.init_schema()`)."""
    for stmt in _statements("sql/data.sql"):
        db.client().command(stmt)


def _count(sql: str, **params) -> int:
    return int(db.client().query(sql, parameters=params).result_rows[0][0])


@observe(name="data.load_m5")
def load_m5(
    limit_items_per_store: int | None = None,
    *,
    source: str = "auto",
    url: str = M5_URL,
    force: bool = False,
) -> dict:
    """Charge les ventes M5 dans `raw_series` (source = 'm5') puis remplit `series_meta`.

    `source` : `'table'` copie la table `m5_sales` déjà présente dans la base (rapide, rien à
    télécharger) ; `'url'` lit le Parquet de Hugging Face par `url()` ; `'auto'` prend la table
    si elle existe.

    `limit_items_per_store=N` garde les N produits les plus vendus **de chaque catégorie**,
    les mêmes dans les 10 magasins (un transfert n'a de sens que si le produit existe des
    deux côtés) : 3 × N produits par magasin. Sans limite : les 3 049 produits.

    Ne recharge pas si des séries produit × magasin M5 sont déjà là, sauf `force=True`.
    Seules les séries au format M5 (`FOODS_3_090_CA_3`) sont touchées.
    """
    existing = _count(
        f"SELECT uniqExact(series_id) FROM {db.T}.raw_series "
        f"WHERE source = 'm5' AND match(series_id, '{ITEM_SERIES_RE}')"
    )
    if existing and not force:
        build_series_meta()
        return {"skipped": True, **stats()}
    if existing:
        db.client().command(
            f"ALTER TABLE {db.T}.raw_series DELETE "
            f"WHERE source = 'm5' AND match(series_id, '{ITEM_SERIES_RE}')",
            settings={"mutations_sync": 2},
        )

    if source == "auto":
        source = "table" if _has_table("m5_sales") else "url"
    n = int(limit_items_per_store) if limit_items_per_store else 0

    if source == "table":
        top = (
            f"""
            AND item_id IN (
                SELECT item_id FROM {db.T}.m5_sales
                GROUP BY item_id, cat_id ORDER BY sum(sales) DESC, item_id LIMIT {n} BY cat_id
            )"""
            if n
            else ""
        )
        sql = f"""
            INSERT INTO {db.T}.raw_series (series_id, ts, value, source)
            SELECT id, toDateTime64(date, 3, 'UTC'), toFloat64(sales), 'm5'
            FROM {db.T}.m5_sales
            WHERE match(id, '{ITEM_SERIES_RE}') {top}"""
    elif source == "url":
        src = "'" + url.replace("\\", "\\\\").replace("'", "\\'") + "'"
        top = (
            f"""
            AND {_ITEM_OF_ID} IN (
                SELECT {_ITEM_OF_ID} AS item FROM url({src}, 'Parquet')
                GROUP BY item, {_CAT_OF_ID} AS cat
                ORDER BY sum(arraySum(x -> ifNull(x, 0), target)) DESC, item
                LIMIT {n} BY cat
            )"""
            if n
            else ""
        )
        sql = f"""
            INSERT INTO {db.T}.raw_series (series_id, ts, value, source)
            SELECT id, toDateTime64(t, 3, 'UTC'), toFloat64(v), 'm5'
            FROM url({src}, 'Parquet')
            ARRAY JOIN timestamp AS t, target AS v
            WHERE v IS NOT NULL {top}"""
    else:
        raise ValueError("source vaut 'auto', 'table' ou 'url'")

    db.client().command(sql, settings={"max_execution_time": 3600, "max_http_get_redirects": 10})
    build_series_meta()
    out = {"source": source, **stats()}
    langfuse.update_current_span(output=out)
    return out


def _has_table(name: str) -> bool:
    return bool(
        _count(
            "SELECT count() FROM system.tables WHERE database = {d:String} AND name = {n:String}",
            d=db.T,
            n=name,
        )
    )


@observe(name="data.build_series_meta")
def build_series_meta() -> int:
    """Remplit `series_meta` en SQL depuis les ids de `raw_series` : produits puis rayons."""
    c = db.client()
    c.command(f"TRUNCATE TABLE IF EXISTS {db.T}.series_meta")
    c.command(
        f"""
        INSERT INTO {db.T}.series_meta
        SELECT
            id AS series_id,
            {_ITEM_OF_ID} AS item_id,
            concat(p[1], '_', p[2]) AS dept_id,
            p[1] AS cat_id,
            concat(p[4], '_', p[5]) AS store_id,
            p[4] AS state_id,
            'item' AS level
        FROM (
            SELECT DISTINCT series_id AS id, splitByChar('_', series_id) AS p
            FROM {db.T}.raw_series
            WHERE source = 'm5' AND match(series_id, '{ITEM_SERIES_RE}')
        )
        """
    )
    c.command(
        f"""
        INSERT INTO {db.T}.series_meta
        SELECT DISTINCT
            concat(dept_id, '_', store_id), '', dept_id, cat_id, store_id, state_id, 'dept'
        FROM {db.T}.series_meta
        WHERE level = 'item'
        """
    )
    return _count(f"SELECT count() FROM {db.T}.series_meta FINAL")


def stats() -> dict:
    """Ce qu'il faut coller dans le ticket : séries, lignes, période, magasins."""
    row = (
        db.client()
        .query(
            f"""
        SELECT uniqExact(series_id), count(), toDate(min(ts)), toDate(max(ts))
        FROM {db.T}.raw_series
        WHERE source = 'm5' AND match(series_id, '{ITEM_SERIES_RE}')
        """
        )
        .result_rows[0]
    )
    meta = (
        db.client()
        .query(
            f"""
        SELECT countIf(level = 'item'), countIf(level = 'dept'),
               uniqExactIf(item_id, level = 'item'), uniqExact(store_id), uniqExact(state_id)
        FROM {db.T}.series_meta FINAL
        """
        )
        .result_rows[0]
    )
    return {
        "series": int(row[0]),
        "rows": int(row[1]),
        "first_day": str(row[2]),
        "last_day": str(row[3]),
        "item_series": int(meta[0]),
        "dept_series": int(meta[1]),
        "items": int(meta[2]),
        "stores": int(meta[3]),
        "states": int(meta[4]),
    }
