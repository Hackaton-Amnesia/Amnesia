"""Prévisions de stock dans la base du magasin. On ajoute, on n'efface pas.

Une base par magasin (`store_ca_1` … `store_wi_3`). Dedans, une table MergeTree
par horizon : `pred_h1`, `pred_h7`, `pred_h28`, `pred_h91`.

Les anciennes tables `hackathon.pred_{magasin}_h*` ne sont plus alimentées.
On ne les supprime pas : elles contiennent déjà des lignes.
"""

import math
import re
from datetime import UTC, date, datetime

STORES = ("CA_1", "CA_2", "CA_3", "CA_4", "TX_1", "TX_2", "TX_3", "WI_1", "WI_2", "WI_3")
HORIZONS = (1, 7, 28, 91)
ORDER_BY = "(predicted_at, series_id, step)"
PRED_COLUMNS = (
    "run_id",
    "series_id",
    "item_id",
    "cat_id",
    "dept_id",
    "state_id",
    "store_id",
    "horizon_days",
    "step",
    "ts",
    "on_hand_median",
    "on_hand_q10",
    "on_hand_q90",
    "demand_median",
    "demand_q10",
    "demand_q90",
    "forecast_id",
    "model_name",
    "model_size",
    "purpose",
    "predicted_at",
)

_TABLE = re.compile(r"^store_[a-z]{2}_[0-9]+\.pred_h(1|7|28|91)$")

_DDL = """
CREATE TABLE IF NOT EXISTS {table}
(
    run_id          String,
    series_id       LowCardinality(String),
    item_id         LowCardinality(String),
    cat_id          LowCardinality(String),
    dept_id         LowCardinality(String),
    state_id        LowCardinality(String),
    store_id        LowCardinality(String),
    horizon_days    UInt16,
    step            UInt32,
    ts              DateTime64(3, 'UTC'),
    on_hand_median  Float64,
    on_hand_q10     Float64,
    on_hand_q90     Float64,
    demand_median   Float64,
    demand_q10      Float64,
    demand_q90      Float64,
    forecast_id     UUID,
    model_name      LowCardinality(String),
    model_size      LowCardinality(String),
    purpose         LowCardinality(String),
    predicted_at    DateTime64(3, 'UTC')
)
ENGINE = MergeTree
ORDER BY (predicted_at, series_id, step)
"""


def store_database(store_id: str) -> str:
    """`CA_1` → `store_ca_1`. Seuls les dix magasins connus sont acceptés."""
    if store_id not in STORES:
        raise ValueError(f"store_id invalide pour une base magasin : {store_id!r}")
    return f"store_{store_id.lower()}"


def prediction_table(horizon_days: int) -> str:
    """`pred_h1`, `pred_h7`, `pred_h28` ou `pred_h91`."""
    horizon = int(horizon_days)
    if horizon not in HORIZONS:
        raise ValueError(f"horizon_days invalide : {horizon_days}")
    return f"pred_h{horizon}"


def qualified_prediction(store_id: str, horizon_days: int) -> str:
    """`store_ca_1.pred_h28`."""
    name = f"{store_database(store_id)}.{prediction_table(horizon_days)}"
    if _TABLE.fullmatch(name) is None:
        raise ValueError(f"nom de table de prévision invalide : {name}")
    return name


def prediction_ddl(store_id: str, horizon_days: int) -> str:
    """CREATE TABLE IF NOT EXISTS, MergeTree, append-only."""
    return _DDL.format(table=qualified_prediction(store_id, horizon_days)).strip()


def horizon_days_for(freq: str, steps: int) -> int:
    """13 pas de 7 jours = 91 jours. Les autres horizons sont déjà en jours."""
    if freq not in {"D", "1D"}:
        return 91
    return int(steps)


def selected_stores(states: list[str] | None, store_ids: list[str] | None) -> list[str]:
    """Magasins demandés, filtrés par État. `store_ids` restreint encore la liste."""
    chosen = list(STORES if store_ids is None else store_ids)
    for store_id in chosen:
        store_database(store_id)
    if states:
        allowed = set(states)
        chosen = [store_id for store_id in chosen if store_id.split("_", 1)[0] in allowed]
    return chosen


def _literal(value: object) -> str:
    if isinstance(value, datetime):
        text = value.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
        return f"toDateTime64('{text}', 3, 'UTC')"
    if isinstance(value, date):
        return f"toDate('{value.isoformat()}')"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if math.isnan(value):
            return "nan"
        if math.isinf(value):
            return "inf" if value > 0 else "-inf"
        return repr(float(value))
    if value is None:
        return "nan"
    if isinstance(value, str):
        escaped = value.replace("\\", "\\\\").replace("'", "\\'")
        return f"'{escaped}'"
    raise TypeError(f"valeur SQL non prise en charge : {type(value).__name__}")


def insert_sql(table: str, rows: list[dict]) -> str:
    """INSERT explicite. Pas de DELETE, pas de remplacement."""
    if _TABLE.fullmatch(table) is None:
        raise ValueError(f"refus d'écrire hors des tables pred_h* : {table}")
    if not rows:
        raise ValueError("rien à insérer")
    header = ", ".join(PRED_COLUMNS)
    values = ", ".join(
        "(" + ", ".join(_literal(row[column]) for column in PRED_COLUMNS) + ")" for row in rows
    )
    return f"INSERT INTO {table} ({header}) VALUES {values}"


def ensure_prediction_tables(client, stores: list[str] | None = None) -> list[str]:
    """CREATE TABLE IF NOT EXISTS des quatre horizons, dans chaque base magasin présente."""
    chosen = list(STORES) if stores is None else list(stores)
    if not chosen:
        return []
    wanted = [store_database(store_id) for store_id in chosen]
    listed = ", ".join(f"'{name}'" for name in wanted)
    present = {
        row["name"]
        for row in client.query(f"SELECT name FROM system.databases WHERE name IN ({listed})")
    }
    ready: list[str] = []
    for store_id in chosen:
        if store_database(store_id) not in present:
            continue
        for horizon in HORIZONS:
            client.command(prediction_ddl(store_id, horizon))
            ready.append(qualified_prediction(store_id, horizon))
    return ready


def append_stock_rows(rows: list[dict], client) -> dict[str, int]:
    """Ajoute les lignes. Une seconde exécution laisse le premier `predicted_at` en place."""
    if not rows:
        return {}
    grouped: dict[str, list[dict]] = {}
    for row in rows:
        table = qualified_prediction(row["store_id"], int(row["horizon_days"]))
        grouped.setdefault(table, []).append(row)
    counts: dict[str, int] = {}
    for table, group in grouped.items():
        client.insert(table, group)
        counts[table] = len(group)
    return counts
