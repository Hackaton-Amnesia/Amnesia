"""Table `signals` du lot forecast."""

import re

from hack import db
from hack.config import ROOT


def _statements(path: str) -> list[str]:
    sql = (ROOT / path).read_text().replace("{db}", db.T)
    lines = [
        re.sub(r"\s+--.*$", "", ln) for ln in sql.splitlines() if not ln.strip().startswith("--")
    ]
    return [s for s in "\n".join(lines).split(";") if s.strip()]


def init_schema() -> None:
    """Crée `signals` (après `db.init_schema()`)."""
    for stmt in _statements("sql/pipeline.sql"):
        db.client().command(stmt)
