"""Rule 5: agents only *propose* actions. A human approves; execution goes to a sandbox."""

import json

from hack import db
from hack.tracing import observe, trace_id

T = "hackathon.actions"


@observe(name="action.propose")
def propose(*, run_id: str, kind: str, payload: dict, rationale: str) -> str:
    action_id, ts = db.new_id(), db.now()
    db.insert_rows(
        "actions",
        [
            {
                "action_id": action_id,
                "run_id": run_id,
                "kind": kind,
                "payload": json.dumps(payload),
                "rationale": rationale,
                "status": "pending",
                "decided_by": "",
                "created_at": ts,
                "version": ts,
                "trace_id": trace_id(),
            }
        ],
    )
    return action_id


def pending() -> list[dict]:
    res = db.client().query(
        f"SELECT action_id, kind, payload, rationale, created_at FROM {T} FINAL "
        "WHERE status = 'pending' ORDER BY created_at"
    )
    return [dict(zip(res.column_names, r, strict=True)) for r in res.result_rows]


def decide(action_id: str, *, approve: bool, by: str) -> None:
    res = db.client().query(
        f"SELECT * FROM {T} FINAL WHERE action_id = {{a:UUID}}", parameters={"a": action_id}
    )
    if not res.result_rows:
        raise KeyError(action_id)
    row = dict(zip(res.column_names, res.result_rows[0], strict=True))
    row.update(status="approved" if approve else "rejected", decided_by=by, version=db.now())
    db.insert_rows("actions", [row])
    if approve:
        execute_sandbox(row)


def execute_sandbox(row: dict) -> None:
    """Sandbox executor: logs only. Replace with a sandbox ticket/order API if you have one."""
    print(f"[SANDBOX] {row['kind']}: {row['payload']}")
    row.update(status="executed_sandbox", version=db.now())
    db.insert_rows("actions", [row])
