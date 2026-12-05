"""Allowed/denied demo per role. Needs the roles from rbac.sql and an admin with access management.

Creates one example user per role with a random password held in memory only (never printed or stored),
connects as that user, runs one in-scope and one out-of-scope query per role.
Run: uv run python scripts/stores/rbac_check.py
"""

from __future__ import annotations

import secrets

import clickhouse_connect

from hack import db
from hack.config import settings

CASES = {
    "role_store_director_tx_3": (
        "SELECT count() FROM store_tx_3.inventory",
        "SELECT count() FROM store_tx_1.sales",
    ),
    "role_state_agent_tx": (
        "SELECT count() FROM store_tx_1.sales",
        "SELECT count() FROM store_ca_1.sales",
    ),
    "role_rayon_agent": (
        "SELECT sum(units) FROM hq.v_sales",
        "SELECT count() FROM store_tx_3.purchase_orders",
    ),
    "role_agent_writer": (
        "INSERT INTO hq.actions (run_id, kind) VALUES ('rbac-demo', 'noop')",
        "SELECT count() FROM hq.actions",
    ),
}


def run_as(user: str, pwd: str, sql: str) -> str:
    c = clickhouse_connect.get_client(
        host=settings.ch_host,
        port=settings.ch_port,
        username=user,
        password=pwd,
        secure=settings.ch_secure,
    )
    try:
        return "OK " + str(c.command(sql))
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        return (
            "DENIED"
            if "ACCESS_DENIED" in msg or "Not enough privileges" in msg
            else "ERROR " + msg[:120]
        )


def main() -> None:
    admin = db.client()
    for role, (ok_sql, ko_sql) in CASES.items():
        user = "u_" + role.removeprefix("role_")
        pwd = secrets.token_urlsafe(24)
        admin.command(f"CREATE USER OR REPLACE {user} IDENTIFIED WITH sha256_password BY '{pwd}'")
        admin.command(f"GRANT {role} TO {user}")
        admin.command(f"SET DEFAULT ROLE {role} TO {user}")
        print(
            f"{role}\n  in scope : {ok_sql}\n    -> {run_as(user, pwd, ok_sql)}"
            f"\n  out scope: {ko_sql}\n    -> {run_as(user, pwd, ko_sql)}"
        )
        print(admin.query(f"SHOW GRANTS FOR {role}").result_rows)


if __name__ == "__main__":
    main()
