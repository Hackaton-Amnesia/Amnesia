"""ClickHouse access: schema init + typed inserts."""

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from functools import lru_cache

import clickhouse_connect
import pandas as pd
from clickhouse_connect.driver.client import Client

from hack.config import ROOT, settings


@lru_cache(maxsize=1)
def client() -> Client:
    return clickhouse_connect.get_client(
        host=settings.ch_host,
        port=settings.ch_port,
        username=settings.ch_user,
        password=settings.ch_password,
        secure=settings.ch_secure,
    )


def init_schema() -> None:
    sql = (ROOT / "sql" / "schema.sql").read_text()
    lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
    for stmt in "\n".join(lines).split(";"):
        if stmt.strip():
            client().command(stmt)


def now() -> datetime:
    return datetime.now(UTC)


def new_id() -> str:
    return str(uuid.uuid4())


T = f"{settings.ch_database}"


def insert_series(df: pd.DataFrame, source: str) -> int:
    """df columns: series_id, ts, value."""
    out = df[["series_id", "ts", "value"]].copy()
    out["ts"] = pd.to_datetime(out["ts"], utc=True)
    out["source"] = source
    client().insert_df(f"{T}.raw_series", out)
    return len(out)


def load_series(series_id: str, until: datetime | None = None) -> pd.DataFrame:
    where = "series_id = {sid:String}"
    params: dict = {"sid": series_id}
    if until is not None:
        where += " AND ts <= {until:DateTime64(3)}"
        params["until"] = until
    return client().query_df(
        f"SELECT ts, value FROM {T}.raw_series FINAL WHERE {where} ORDER BY ts", parameters=params
    )


def insert_rows(table: str, rows: Sequence[dict]) -> None:
    if not rows:
        return
    cols = list(rows[0].keys())
    client().insert(f"{T}.{table}", [[r[c] for c in cols] for r in rows], column_names=cols)


def log_agent_output(
    *,
    run_id: str,
    agent: str,
    model: str,
    input: object,
    output: object,
    input_tokens: int = 0,
    output_tokens: int = 0,
    trace_id: str = "",
) -> None:
    insert_rows(
        "agent_outputs",
        [
            {
                "output_id": new_id(),
                "run_id": run_id,
                "agent": agent,
                "created_at": now(),
                "model": model,
                "input": input if isinstance(input, str) else json.dumps(input, default=str),
                "output": output if isinstance(output, str) else json.dumps(output, default=str),
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                "trace_id": trace_id,
            }
        ],
    )
