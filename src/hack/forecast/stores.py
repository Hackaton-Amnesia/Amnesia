"""Une table d'historique par magasin et par horizon. On ajoute, on n'efface pas."""

import re

from hack import db

HORIZONS = (1, 7, 28, 91)
ORDER_BY = "(predicted_at, series_id, step)"
_STORE = re.compile(r"^[A-Za-z0-9_]+$")

_DDL = """
CREATE TABLE IF NOT EXISTS {table}
(
    run_id         String,
    series_id      LowCardinality(String),
    item_id        LowCardinality(String),
    cat_id         LowCardinality(String),
    dept_id        LowCardinality(String),
    state_id       LowCardinality(String),
    store_id       LowCardinality(String),
    horizon_days   UInt16,
    step           UInt32,
    ts             DateTime64(3, 'UTC'),
    median         Float64,
    q10            Float64,
    q90            Float64,
    forecast_id    UUID,
    model_name     LowCardinality(String),
    model_size     LowCardinality(String),
    purpose        LowCardinality(String),
    predicted_at   DateTime64(3, 'UTC'),
    updated_at     DateTime64(3, 'UTC')
)
ENGINE = MergeTree
ORDER BY (predicted_at, series_id, step)
"""


def prediction_table(store_id: str, horizon_days: int) -> str:
    """`pred_CA_1_h28`. `horizon_days` vaut 1, 7, 28 ou 91."""
    if not isinstance(store_id, str) or _STORE.fullmatch(store_id) is None:
        raise ValueError(f"store_id invalide pour un nom de table : {store_id!r}")
    horizon = int(horizon_days)
    if horizon not in HORIZONS:
        raise ValueError(f"horizon_days invalide : {horizon_days}")
    return f"pred_{store_id}_h{horizon}"


def horizon_days_for(freq: str, steps: int) -> int:
    """13 pas de 7 jours = 91 jours. Les autres horizons sont déjà en jours."""
    if freq not in {"D", "1D"}:
        return 91
    return int(steps)


def ensure_prediction_table(store_id: str, horizon_days: int) -> str:
    name = prediction_table(store_id, horizon_days)
    db.client().command(_DDL.format(table=f"{db.T}.{name}"))
    return name


def append_predictions(rows: list[dict]) -> None:
    """Ajoute les lignes. Les prévisions précédentes restent, datées par `predicted_at`."""
    if not rows:
        return
    grouped: dict[str, list[dict]] = {}
    ready: set[tuple[str, int]] = set()
    for row in rows:
        key = (row["store_id"], int(row["horizon_days"]))
        if key not in ready:
            ensure_prediction_table(*key)
            ready.add(key)
        grouped.setdefault(prediction_table(*key), []).append(row)
    for name, group in grouped.items():
        db.insert_rows(name, group)
