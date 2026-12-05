"""Views for the web UI, built from a run plus the KPI source: flow graph, store, department,
agent calls, trace graph. Shapes follow docs/api-graphe.md (proposed by lot web)."""

import base64
import json
import os
import urllib.request
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

from hack.api.kpis import DEPTS, dept_of
from hack.api.mock import STORES
from hack.api.models import Action, Run
from hack.harness.pricing import cost_usd

SUPPLIER = "supplier"
STATE_LABELS = {"CA": "Californie", "TX": "Texas", "WI": "Wisconsin"}
ZERO = {
    "on_hand": 0, "demand_median": 0, "demand_q90": 0, "gap_median": 0, "gap_q90": 0,
    "stock_known": False, "demand_known": False,
}  # fmt: skip
NUMBERS = ("on_hand", "demand_median", "demand_q90")


def _kpi(row: dict | None) -> dict:
    row = {**ZERO, **(row or {})}
    return {k: row[k] for k in (*NUMBERS, "stock_known", "demand_known")}


def edge(a: Action) -> dict:
    return {
        "id": f"edge_{a.action_id}",
        "source": a.from_store if a.kind == "transfer" else SUPPLIER,
        "target": a.to_store if a.kind == "transfer" else a.store_id,
        "kind": a.kind, "action_id": a.action_id, "item_id": a.item_id,
        "dept_id": dept_of(a.item_id), "cat_id": a.cat_id, "qty_median": a.qty_median,
        "qty_q90": a.qty_q90, "qty_decided": a.qty_decided, "reliability": a.reliability,
        "status": a.status, "reason": a.reason, "proposed_by": a.proposed_by,
    }  # fmt: skip


def flow_graph(run: Run, kpis: Any, state: str | None = None, dept_id: str | None = None) -> dict:
    """Stores grouped by state, a supplier node, and one edge per action."""
    states = [state] if state else list(run.states) or list(STORES)
    by_store = kpis.stores(run.run_id, run.as_of)
    in_dept = [a for a in run.alerts if not dept_id or dept_of(a.item_id) == dept_id]
    flows = [a for a in run.actions if a.kind != "briefing"]  # a briefing is a note, not a flow
    edges = [e for e in map(edge, flows) if not dept_id or e["dept_id"] == dept_id]
    nodes: list[dict] = []
    for s in states:
        stores = []
        for store in STORES[s]:
            alerts = [a for a in in_dept if a.store_id == store]
            sends = any(e["source"] == store for e in edges)
            stores.append(
                {
                    "id": store, "type": "store", "label": store, "state_id": s, "store_id": store,
                    "kpis": {
                        **_kpi(by_store.get(store)), "n_alerts": len(alerts),
                        "days_to_stockout": min((a.days_to_stockout for a in alerts), default=None),
                    },
                    "status": "need" if alerts else ("surplus" if sends else "ok"),
                }
            )  # fmt: skip
        days = [
            n["kpis"]["days_to_stockout"]
            for n in stores
            if n["kpis"]["days_to_stockout"] is not None
        ]
        total = {k: sum(n["kpis"][k] for n in stores) for k in NUMBERS}
        n_alerts = sum(n["kpis"]["n_alerts"] for n in stores)
        nodes.append(
            {
                "id": f"hub_{s}", "type": "state_hub", "label": STATE_LABELS.get(s, s), "state_id": s,
                "kpis": {
                    **total, "n_alerts": n_alerts, "days_to_stockout": min(days, default=None),
                    "stock_known": all(n["kpis"]["stock_known"] for n in stores),
                    "demand_known": all(n["kpis"]["demand_known"] for n in stores),
                },
                "status": "need" if n_alerts else "ok",
            }
        )  # fmt: skip
        nodes.extend(stores)
    nodes.append(
        {
            "id": SUPPLIER, "type": "supplier", "label": "Fournisseurs", "status": "ok",
            "kpis": {**_kpi(None), "n_alerts": 0, "days_to_stockout": None},
        }
    )  # fmt: skip
    ids = {n["id"] for n in nodes}
    return {
        "nodes": nodes,
        "edges": [e for e in edges if e["source"] in ids and e["target"] in ids],
    }


def store_summary(run: Run, kpis: Any, store_id: str, dept_id: str | None = None) -> dict:
    rows = {r["dept_id"]: r for r in kpis.depts(run.run_id, run.as_of, store_id)}
    depts = []
    for d in [dept_id] if dept_id else DEPTS:
        alerts = [a for a in run.alerts if a.store_id == store_id and dept_of(a.item_id) == d]
        row = {**ZERO, **rows.get(d, {})}
        worst = next(
            (r for r in ("unreliable", "watch") if any(a.reliability == r for a in alerts)), None
        )
        days = [a.days_to_stockout for a in alerts]
        if row.get("days_to_stockout") is not None:
            days.append(row["days_to_stockout"])
        depts.append(
            {
                "dept_id": d, "cat_id": d.split("_")[0], **_kpi(row),
                "gap_median": row["gap_median"], "gap_q90": row["gap_q90"],
                "days_to_stockout": min(days, default=None),
                "reliability": worst or row.get("reliability") or ("reliable" if alerts else "watch"),
                "n_items_at_risk": max(len(alerts), int(row.get("n_items_at_risk") or 0)),
            }
        )  # fmt: skip
    edges = [
        edge(a)
        for a in run.actions
        if a.kind != "briefing" and (not dept_id or dept_of(a.item_id) == dept_id)
    ]
    return {
        "store_id": store_id, "state_id": store_id.split("_")[0], "depts": depts,
        "incoming": [e for e in edges if e["target"] == store_id],
        "outgoing": [e for e in edges if e["source"] == store_id],
    }  # fmt: skip


def dept_items(run: Run, kpis: Any, store_id: str, dept_id: str) -> dict:
    """Items of a department. Items the run flags (alert, transfer source) always appear."""
    rows = {r["item_id"]: r for r in kpis.items(run.run_id, run.as_of, store_id, dept_id)}
    alerts = {
        a.item_id: a for a in run.alerts if a.store_id == store_id and dept_of(a.item_id) == dept_id
    }
    sources = {
        a.item_id for a in run.actions if a.from_store == store_id and dept_of(a.item_id) == dept_id
    }
    items = []
    for item in dict.fromkeys([*alerts, *sources, *rows]):
        row, alert = {**ZERO, **rows.get(item, {})}, alerts.get(item)
        items.append(
            {
                "item_id": item, "series_id": row.get("series_id") or f"{item}_{store_id}", **_kpi(row),
                "days_to_stockout": alert.days_to_stockout if alert else row.get("days_to_stockout"),
                "reliability": alert.reliability if alert else row.get("reliability", "watch"),
                "kind": "need" if alert else ("surplus" if item in sources else row.get("kind", "ok")),
            }
        )  # fmt: skip
    return {"store_id": store_id, "dept_id": dept_id, "items": items}


def agent_calls(run: Run, usage: dict[str, dict]) -> list[dict]:
    now, calls = datetime.now(UTC), []
    for s in run.timeline:
        if s.agent == "human":
            continue
        running = s.status != "done"
        calls.append(
            {
                "agent": s.agent, "step": s.step, "started_at": s.started_at, "summary": s.summary,
                "status": ("error" if run.status == "failed" else "running") if running else "done",
                "model": s.model or usage.get(s.agent, {}).get("model", ""),
                "duration_ms": s.duration_ms if s.duration_ms is not None
                else int((now - s.started_at).total_seconds() * 1000),
                "tokens_in": s.tokens_in, "tokens_out": s.tokens_out, "cost_usd": s.cost_usd,
                "langfuse_observation_url": s.langfuse_url or run.langfuse_trace_url or "",
            }
        )  # fmt: skip
    return calls


def timeline_trace(run: Run) -> dict:
    """Fallback trace graph: the run, then one node per timeline step."""
    url, now = run.langfuse_trace_url or "", datetime.now(UTC)
    children = [
        {
            "id": f"step_{i}_{s.step}", "parent_id": "root", "name": s.step, "agent": s.agent,
            "type": "event" if s.agent == "human" else ("generation" if s.tokens_in else "span"),
            "latency_ms": s.duration_ms if s.duration_ms is not None
            else int((now - s.started_at).total_seconds() * 1000),
            "tokens_in": s.tokens_in or None, "tokens_out": s.tokens_out or None,
            "cost_usd": s.cost_usd or None, "status": "ok", "langfuse_url": url,
        }
        for i, s in enumerate(run.timeline)
    ]  # fmt: skip
    root = {
        "id": "root", "parent_id": None, "name": f"run {run.run_id}", "type": "span",
        "latency_ms": sum(c["latency_ms"] for c in children), "langfuse_url": url,
        "status": "error" if run.status == "failed" else "ok",
    }  # fmt: skip
    return {
        "trace_id": run.trace_id or run.run_id,
        "langfuse_trace_url": url,
        "nodes": [root, *children],
        "source": "timeline",
    }


def _langfuse_get(path: str, timeout: float = 6.0) -> dict:
    host = (os.getenv("LANGFUSE_HOST") or os.getenv("LANGFUSE_BASE_URL") or "").rstrip("/")
    public, secret = os.getenv("LANGFUSE_PUBLIC_KEY", ""), os.getenv("LANGFUSE_SECRET_KEY", "")
    if not (host and public and secret):
        raise RuntimeError("Langfuse keys missing")
    token = base64.b64encode(f"{public}:{secret}".encode()).decode()
    req = urllib.request.Request(f"{host}{path}", headers={"Authorization": f"Basic {token}"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.load(res)


MAX_OBSERVATION_PAGES = 20  # 20 pages of 1000 (or 100 with inputs and outputs): ample for a run


def fetch_observations(
    trace_id: str, io: bool = False, timeout: float = 6.0, observation_id: str | None = None
) -> list[dict]:
    """Every observation of a trace, from the Langfuse public API. io=True adds inputs and outputs.

    `observation_id` reads that one observation only: inputs and outputs of a whole run take
    minutes to come back, one observation takes under a second.

    Langfuse answers page by page: follow `meta.cursor` until it is gone. A page may be empty
    while a cursor is still present, so the cursor alone decides when to stop.
    """
    fields = "core,basic,usage,model" + (",io,metadata" if io else "")
    since = (datetime.now(UTC) - timedelta(days=2)).date().isoformat()
    query = {
        "fields": fields,
        "traceId": trace_id,
        "fromStartTime": f"{since}T00:00:00Z",
        "limit": 100 if io else 1000,
    }
    if observation_id:
        query["filter"] = json.dumps(
            [{"type": "string", "column": "id", "operator": "=", "value": observation_id}]
        )
    found: list[dict] = []
    cursor = None
    for _ in range(MAX_OBSERVATION_PAGES):
        page_query = {**query, **({"cursor": cursor} if cursor else {})}
        page = _langfuse_get(f"/api/public/v2/observations?{urlencode(page_query)}", timeout)
        found.extend(page.get("data") or [])
        cursor = (page.get("meta") or {}).get("cursor")
        if not cursor:
            break
    return found


MAX_IO_CHARS = 20_000


def _clip(value: Any) -> Any:
    """Inputs and outputs as the UI shows them: parsed when JSON, cut when very long."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return value if len(value) <= MAX_IO_CHARS else value[:MAX_IO_CHARS] + "… [coupé]"
    text = json.dumps(value, default=str, ensure_ascii=False)
    return value if len(text) <= MAX_IO_CHARS else text[:MAX_IO_CHARS] + "… [coupé]"


def observation_detail(run: Run, o: dict) -> dict:
    if run.trace_id and o.get("traceId") not in (None, run.trace_id):
        raise LookupError("observation of another run")
    url = run.langfuse_trace_url or ""
    return {
        "id": o["id"], "name": o.get("name") or "", "type": (o.get("type") or "SPAN").lower(),
        "input": _clip(o.get("input")), "output": _clip(o.get("output")),
        "metadata": o.get("metadata"), "model": o.get("model") or o.get("providedModelName"),
        "level": o.get("level"), "status_message": o.get("statusMessage"),
        "started_at": o.get("startTime"), "ended_at": o.get("endTime"),
        "langfuse_url": f"{url}?observation={o['id']}" if url else "", "source": "langfuse",
    }  # fmt: skip


def timeline_detail(run: Run, node_id: str) -> dict:
    """Detail of a node that is not a Langfuse observation: the run itself or a timeline step."""
    url = run.langfuse_trace_url or ""
    base = {
        "id": node_id, "type": "span", "input": None, "metadata": None, "model": None,
        "level": None, "status_message": run.error, "langfuse_url": url, "source": "timeline",
    }  # fmt: skip
    for i, s in enumerate(run.timeline):
        if node_id == f"step_{i}_{s.step}":
            report = run.supervisor if s.agent == "supervisor" else None
            if s.agent.startswith("state_agent_"):
                report = run.states.get(s.agent.removeprefix("state_agent_"))
            return {
                **base, "name": s.step, "input": {"agent": s.agent, "as_of": str(run.as_of)},
                "output": report.model_dump(mode="json") if report else s.summary,
                "model": s.model or None, "started_at": s.started_at, "ended_at": None,
                "langfuse_url": s.langfuse_url or url,
            }  # fmt: skip
    if node_id != "root":
        raise LookupError(node_id)
    return {
        **base, "name": f"run {run.run_id}", "started_at": run.created_at, "ended_at": None,
        "input": {"as_of": str(run.as_of), "states": list(run.states)},
        "output": {"status": run.status, "actions": len(run.actions), "alerts": len(run.alerts)},
    }  # fmt: skip


def langfuse_trace(run: Run, observations: list[dict]) -> dict:
    """The real trace tree: agents, model calls and tool calls, each with its deep link."""
    url = run.langfuse_trace_url or ""
    by_id = {o["id"]: o for o in observations}

    def agent_of(o: dict) -> str | None:
        while o:
            if o.get("type") == "AGENT":
                name = o.get("name") or ""
                # The engine's span is `state_TX`; actions and the timeline say `state_agent_TX`.
                if name.startswith("state_") and not name.startswith("state_agent_"):
                    return f"state_agent_{name[len('state_') :]}"
                return name
            o = by_id.get(o.get("parentObservationId"))
        return None

    def ms(o: dict) -> int:
        try:
            start = datetime.fromisoformat(o["startTime"])
            end = datetime.fromisoformat(o["endTime"])
            return int((end - start).total_seconds() * 1000)
        except (KeyError, TypeError, ValueError, AttributeError):
            return 0

    kinds = {"GENERATION": "generation", "TOOL": "tool", "EVENT": "event"}
    nodes = []
    for o in sorted(observations, key=lambda o: o.get("startTime") or ""):
        usage, model = o.get("usageDetails") or {}, o.get("providedModelName") or o.get("model")
        t_in, t_out = usage.get("input"), usage.get("output")
        cost = o.get("totalCost")
        if cost is None and model and (t_in or t_out):
            cost = cost_usd(model, t_in or 0, t_out or 0)
        nodes.append(
            {
                "id": o["id"], "parent_id": o.get("parentObservationId") or "root", "name": o.get("name") or "",
                "type": kinds.get(o.get("type"), "span"), "agent": agent_of(o), "model": model,
                "latency_ms": ms(o), "tokens_in": t_in, "tokens_out": t_out, "cost_usd": cost,
                "status": "error" if o.get("level") == "ERROR" else "ok",
                "langfuse_url": f"{url}?observation={o['id']}" if url else "",
            }
        )  # fmt: skip
    root = {
        "id": "root", "parent_id": None, "name": f"run {run.run_id}", "type": "span",
        "latency_ms": sum(n["latency_ms"] for n in nodes if n["parent_id"] == "root"),
        "status": "error" if run.status == "failed" else "ok", "langfuse_url": url,
    }  # fmt: skip
    return {
        "trace_id": run.trace_id or run.run_id,
        "langfuse_trace_url": url,
        "nodes": [root, *nodes],
        "source": "langfuse",
    }
