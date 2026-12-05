"""Where runs and actions live. ClickHouse for real, memory for tests."""

import json
import threading
import uuid
from datetime import UTC, datetime, timedelta

from hack.api.models import Action, Run


def _now() -> datetime:
    return datetime.now(UTC)


def action_from_payload(
    *,
    action_id: str,
    run_id: str,
    kind: str,
    payload: dict,
    rationale: str,
    status: str,
    decided_by: str,
) -> Action:
    """Build the API shape of an action from what an agent proposed (AGENTS.md section 5.2)."""
    target = payload.get("to_store") or payload.get("store_id") or ""
    item = payload.get("item_id", "")
    return Action(
        action_id=action_id,
        run_id=run_id,
        kind=kind,
        stage="state" if kind == "transfer" else "supervisor",
        state_id=payload.get("state_id") or target.split("_")[0],
        item_id=item,
        cat_id=item.split("_")[0],
        series_id=payload.get("series_id") or f"{item}_{target}",
        from_store=payload.get("from_store"),
        to_store=payload.get("to_store"),
        store_id=payload.get("store_id"),
        qty_median=payload.get("qty_median", 0),
        qty_q90=payload.get("qty_q90", payload.get("qty_median", 0)),
        qty_decided=payload.get("qty_decided"),
        reason=payload.get("reason") or payload.get("texte") or rationale,
        forecast_id=str(payload.get("forecast_id", "")),
        reliability=payload.get("reliability", "watch"),
        proposed_by=payload.get("proposed_by", ""),
        status=status,
        decision=payload.get("decision"),
        decided_by=decided_by,
        decided_at=payload.get("decided_at"),
        payload=payload,
    )


class MemoryStore:
    """Same interface as ClickHouseStore, nothing leaves the process."""

    def __init__(self) -> None:
        self._runs: dict[str, str] = {}
        self._actions: dict[str, dict] = {}
        self._lock = threading.Lock()

    def init(self) -> None:
        pass

    def save_run(self, run: Run) -> None:
        self._runs[run.run_id] = run.model_dump_json()

    def load_runs(self) -> list[Run]:
        return [Run.model_validate_json(p) for p in self._runs.values()]

    def propose(self, *, run_id: str, kind: str, payload: dict, rationale: str) -> str:
        action_id = str(uuid.uuid4())
        with self._lock:
            self._actions[action_id] = {
                "action_id": action_id, "run_id": run_id, "kind": kind, "payload": dict(payload),
                "rationale": rationale, "status": "pending", "decided_by": "", "created_at": _now(),
            }  # fmt: skip
        return action_id

    def list_actions(self, run_id: str) -> list[Action]:
        rows = sorted(
            (r for r in self._actions.values() if r["run_id"] == run_id),
            key=lambda r: r["created_at"],
        )
        return [_to_action(r) for r in rows]

    def get_action(self, action_id: str) -> Action:
        return _to_action(self._actions[action_id])

    def decide(self, action_id: str, *, decision: str, by: str, qty: float | None) -> Action:
        with self._lock:
            row = self._actions[action_id]
            _apply_decision(row, decision, by, qty)
        return _to_action(row)

    def usage_by_agent(self, run_id: str) -> dict[str, dict]:
        return {}


class ClickHouseStore:
    """Runs in `runs` (one JSON snapshot per run), actions in the shared `actions` table."""

    def __init__(self) -> None:
        from clickhouse_connect import common

        # The engine queries from several threads (three state agents at once). With a
        # session id, clickhouse-connect refuses concurrent queries on one client.
        common.set_setting("autogenerate_session_id", False)
        from hack import db

        db.client.cache_clear()  # a client created before the setting would keep its session
        self.db = db

    def init(self) -> None:
        from hack.config import ROOT

        sql = (ROOT / "sql" / "api.sql").read_text().replace("{db}", self.db.T)
        lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
        for stmt in "\n".join(lines).split(";"):
            if stmt.strip():
                self.db.client().command(stmt)

    def save_run(self, run: Run) -> None:
        self.db.insert_rows(
            "runs",
            [
                {
                    "run_id": run.run_id,
                    "as_of": run.as_of,
                    "status": run.status,
                    "created_at": run.created_at,
                    "updated_at": _now(),
                    "trace_id": run.trace_id or "",
                    "cost_usd": run.cost_usd,
                    "payload": run.model_dump_json(),
                }
            ],
        )

    def load_runs(self, limit: int = 50) -> list[Run]:
        res = self.db.client().query(
            f"SELECT payload FROM {self.db.T}.runs FINAL ORDER BY created_at DESC LIMIT {int(limit)}"
        )
        return [Run.model_validate_json(r[0]) for r in res.result_rows]

    def propose(self, *, run_id: str, kind: str, payload: dict, rationale: str) -> str:
        from hack import actions

        return actions.propose(run_id=run_id, kind=kind, payload=payload, rationale=rationale)

    def _rows(self, where: str, params: dict) -> list[dict]:
        res = self.db.client().query(
            f"SELECT toString(action_id) AS id, run_id, kind, payload, rationale, "
            f"toString(status) AS status, decided_by, created_at, trace_id "
            f"FROM {self.db.T}.actions FINAL WHERE {where} ORDER BY created_at",
            parameters=params,
        )
        rows = [dict(zip(res.column_names, r, strict=True)) for r in res.result_rows]
        for row in rows:
            row["action_id"] = row.pop("id")  # not aliased in SQL: it would shadow the UUID column
            row["payload"] = json.loads(row["payload"] or "{}")
        return rows

    def list_actions(self, run_id: str) -> list[Action]:
        return [_to_action(r) for r in self._rows("run_id = {r:String}", {"r": run_id})]

    def get_action(self, action_id: str) -> Action:
        rows = self._rows("toString(action_id) = {a:String}", {"a": action_id})
        if not rows:
            raise KeyError(action_id)
        return _to_action(rows[0])

    def decide(self, action_id: str, *, decision: str, by: str, qty: float | None) -> Action:
        rows = self._rows("toString(action_id) = {a:String}", {"a": action_id})
        if not rows:
            raise KeyError(action_id)
        row = rows[0]
        _apply_decision(row, decision, by, qty)
        base = {**row, "payload": json.dumps(row["payload"], default=str)}
        now = _now()
        if row["status"] in ("rejected", "approved"):
            versions = [(row["status"], now)]
        else:  # approved by a human, then "executed" in the sandbox only: nothing real happens
            versions = [("approved", now), ("executed_sandbox", now + timedelta(milliseconds=1))]
        self.db.insert_rows("actions", [{**base, "status": s, "version": v} for s, v in versions])
        return _to_action(row)

    def usage_by_agent(self, run_id: str) -> dict[str, dict]:
        """Tokens per agent, from the `agent_outputs` rows that hack.llm.chat writes."""
        res = self.db.client().query(
            f"SELECT agent, sum(input_tokens), sum(output_tokens), any(model), count() "
            # `model = 'report'` rows are the agents' own reports (lot agents), not model calls.
            f"FROM {self.db.T}.agent_outputs WHERE run_id = {{r:String}} AND model != 'report' "
            f"GROUP BY agent",
            parameters={"r": run_id},
        )
        return {
            r[0]: {
                "tokens_in": int(r[1]),
                "tokens_out": int(r[2]),
                "model": r[3],
                "calls": int(r[4]),
            }
            for r in res.result_rows
        }


def _default_quantity(payload: dict) -> float:
    """What a plain approval signs.

    An order that carries a service-level quantity (`qty_service_level`, written by the
    supervisor from the Timestral quantiles at the category's target) signs that quantity.
    Otherwise the q90, unless the agent could not cover it (a transfer is capped by what the
    source store can spare, so its q90 may be below its median, even zero).
    """
    service = payload.get("qty_service_level")
    if payload.get("kind") == "order" and service is not None:
        return float(service)
    return max(payload.get("qty_q90") or 0, payload.get("qty_median") or 0)


def _apply_decision(row: dict, decision: str, by: str, qty: float | None) -> None:
    if row["status"] != "pending":
        raise ValueError(f"action already decided: {row['status']}")
    if decision == "edit" and qty is None:
        raise ValueError("qty is required when decision = edit")
    payload = row["payload"]
    payload["decision"], payload["decided_at"] = decision, _now().isoformat()
    row["decided_by"] = by
    if decision == "reject":
        row["status"] = "rejected"
    elif row["kind"] == "briefing":
        row["status"] = "approved"  # acknowledged: nothing to execute
    else:
        payload["qty_decided"] = qty if decision == "edit" else _default_quantity(payload)
        row["status"] = "executed_sandbox"


def _to_action(row: dict) -> Action:
    return action_from_payload(
        action_id=row["action_id"], run_id=row["run_id"], kind=row["kind"], payload=row["payload"],
        rationale=row["rationale"], status=row["status"], decided_by=row["decided_by"],
    )  # fmt: skip
