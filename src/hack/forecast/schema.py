"""Table `signals` du lot forecast, et tables de stock `pred_h*` par magasin."""

import re

from hack import db
from hack.config import ROOT, settings


def _statements(path: str) -> list[str]:
    sql = (ROOT / path).read_text().replace("{db}", db.T)
    lines = [
        re.sub(r"\s+--.*$", "", ln) for ln in sql.splitlines() if not ln.strip().startswith("--")
    ]
    return [s for s in "\n".join(lines).split(";") if s.strip()]


def init_schema() -> None:
    """Crée `signals`, puis `pred_h1/h7/h28/h91` dans chaque base magasin présente."""
    for stmt in _statements("sql/pipeline.sql"):
        db.client().command(stmt)
    if settings.ch_database.startswith("hackathon_test"):
        return
    from hack.forecast.link import store_client
    from hack.forecast.stores import ensure_prediction_tables

    ensure_prediction_tables(store_client())
