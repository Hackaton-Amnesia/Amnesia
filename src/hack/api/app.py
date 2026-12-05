"""HTTP API for the web UI. Contract: AGENTS.md section 5.4.

HACK_ENGINE=mock (default) serves realistic fake runs with no external dependency.
The real engine (pipeline + agents + ClickHouse + Langfuse) plugs in behind the same routes.
"""

import os
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from hack.api import chat, views
from hack.api.mock import MockEngine
from hack.api.models import (
    Action,
    DecisionIn,
    Forecast,
    InstructionsIn,
    Run,
    RunCreate,
    RunCreated,
    RunSummary,
)
from hack.harness import steering
from hack.tracing import langfuse

app = FastAPI(title="Amnesia API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@lru_cache(maxsize=1)
def engine() -> Any:
    name = os.getenv("HACK_ENGINE", "mock")
    if name == "mock":
        return MockEngine()
    if name == "real":
        from hack.api.engine import RealEngine
        from hack.api.kpis import HqKpis, InventoryKpis, SignalsKpis
        from hack.api.ports import Ports
        from hack.api.store import ClickHouseStore

        store, ports = ClickHouseStore(), Ports()
        if ports.stages["forecast"] == "real":
            ports.kpis = SignalsKpis()  # stock and Timestral demand, as the pipeline computed them
        else:  # stock only: the per-store databases when they exist, else hackathon.inventory
            ports.kpis = HqKpis() if HqKpis.available() else InventoryKpis()
        return RealEngine(store, ports)
    raise RuntimeError(f"HACK_ENGINE={name}: expected 'mock' or 'real'")


def _run_or_404(run_id: str) -> Run:
    try:
        return engine().get_run(run_id)
    except KeyError:
        raise HTTPException(404, f"unknown run: {run_id}") from None


@app.get("/health")
def health() -> dict:
    eng = engine()
    return {
        "ok": True,
        "engine": eng.name,
        "stages": getattr(getattr(eng, "ports", None), "stages", None),
        "stock_source": type(eng.kpis).__name__,
    }


@app.post("/runs", response_model=RunCreated, status_code=201)
def create_run(body: RunCreate | None = None) -> RunCreated:
    body = body or RunCreate()
    return RunCreated(run_id=engine().create_run(body.as_of, body.states).run_id)


@app.get("/runs", response_model=list[RunSummary])
def list_runs() -> list[RunSummary]:
    return [
        RunSummary(
            run_id=r.run_id,
            as_of=r.as_of,
            status=r.status,
            created_at=r.created_at,
            n_alerts=len(r.alerts),
            n_pending=sum(a.status == "pending" for a in r.actions),
        )
        for r in engine().list_runs()
    ]


@app.get("/runs/latest", response_model=Run)
def latest_run() -> Run:
    """Last finished run: the fallback for the demo if live calls are slow."""
    run = engine().latest_done()
    if run is None:
        raise HTTPException(404, "no finished run yet")
    return run


@app.get("/runs/{run_id}", response_model=Run)
def get_run(run_id: str) -> Run:
    return _run_or_404(run_id)


@app.get("/runs/{run_id}/forecast", response_model=Forecast)
def get_forecast(
    run_id: str, series_id: str, horizon: int = Query(28, description="28 (daily) or 91 (weekly)")
) -> Forecast:
    _run_or_404(run_id)
    if horizon not in (28, 91):
        raise HTTPException(422, "horizon must be 28 or 91")
    try:
        return engine().forecast(run_id, series_id, horizon)
    except LookupError as err:
        raise HTTPException(404, str(err)) from None


@app.post("/actions/{action_id}/decision", response_model=Action)
def decide(action_id: str, body: DecisionIn) -> Action:
    """Human checkpoint. Once every action of a stage is decided, the run moves on."""
    try:
        return engine().decide(action_id, body)
    except KeyError:
        raise HTTPException(404, f"unknown action: {action_id}") from None
    except ValueError as err:
        raise HTTPException(409, str(err)) from None


# ---------- views for the web UI (docs/api-graphe.md) ----------

STATES = ("CA", "TX", "WI")


@app.get("/runs/{run_id}/graph")
def flow_graph(run_id: str, state: str | None = None, dept_id: str | None = None) -> dict:
    """Stores, state hubs, supplier and one edge per action, with stock and demand per store."""
    if state is not None and state not in STATES:
        raise HTTPException(422, "state must be CA, TX or WI")
    return views.flow_graph(_run_or_404(run_id), engine().kpis, state, dept_id)


@app.get("/runs/{run_id}/stores/{store_id}")
def store_summary(run_id: str, store_id: str, dept_id: str | None = None) -> dict:
    if store_id.split("_")[0] not in STATES:
        raise HTTPException(404, f"unknown store: {store_id}")
    return views.store_summary(_run_or_404(run_id), engine().kpis, store_id, dept_id)


@app.get("/runs/{run_id}/stores/{store_id}/depts/{dept_id}")
def dept_items(run_id: str, store_id: str, dept_id: str) -> dict:
    if store_id.split("_")[0] not in STATES:
        raise HTTPException(404, f"unknown store: {store_id}")
    return views.dept_items(_run_or_404(run_id), engine().kpis, store_id, dept_id)


@app.get("/runs/{run_id}/agents")
def agent_calls(run_id: str) -> list[dict]:
    return views.agent_calls(_run_or_404(run_id), engine().usage(run_id))


@app.post("/runs/{run_id}/agents/{agent}/rerun")
def rerun_agent(run_id: str, agent: str, body: dict) -> dict:
    _run_or_404(run_id)
    try:
        return engine().rerun(run_id, agent, str(body.get("model", "")))
    except StopIteration:
        raise HTTPException(404, f"unknown agent: {agent}") from None
    except NotImplementedError as err:
        raise HTTPException(501, str(err)) from None


@app.get("/runs/{run_id}/trace-graph")
def trace_graph(run_id: str) -> dict:
    """The Langfuse tree of the run (agents, model calls, tool calls) with deep links."""
    return engine().trace_graph(_run_or_404(run_id))


@app.get("/runs/{run_id}/trace/{observation_id}")
def trace_observation(run_id: str, observation_id: str) -> dict:
    """What one node of the trace received and produced: prompt, tool arguments, result."""
    try:
        return engine().observation(_run_or_404(run_id), observation_id)
    except LookupError:
        raise HTTPException(404, f"unknown observation: {observation_id}") from None


def _agent_or_404(agent: str) -> str:
    if agent not in steering.AGENTS:
        raise HTTPException(404, f"unknown agent: {agent}")
    return agent


@app.get("/agents/{agent}/instructions")
def get_instructions(agent: str) -> dict:
    """Standing instructions of one agent (issue #5). Version 0 = none yet."""
    return steering.get_instructions(_agent_or_404(agent))


@app.put("/agents/{agent}/instructions")
def put_instructions(agent: str, body: InstructionsIn) -> dict:
    """Added to the agent's system prompt from its next model call on, and traced with it."""
    saved = steering.put_instructions(_agent_or_404(agent), body.text, body.by)
    langfuse.create_event(
        name=f"instructions:{agent}",
        input={"text": saved["text"], "by": saved["by"]},
        metadata={"version": saved["version"]},
    )
    return saved


# ---------- talk to the orchestrator ----------


@app.post("/runs/{run_id}/chat", response_model=chat.ChatReply)
def chat_with_orchestrator(run_id: str, body: chat.ChatIn) -> chat.ChatReply:
    """Ask the orchestrator about this run: its state, the agents, the decisions, the stock.

    It answers through Mistral with read-only tools over the run. It cannot decide anything.
    """
    run = _run_or_404(run_id)
    eng = engine()
    tracer = getattr(eng, "tracer", None)
    try:
        if tracer is None:  # mock engine: no run trace to attach to
            return chat.answer(eng, run_id, body)
        with tracer.span(run, "chat", as_type="agent", input={"question": body.message}) as span:
            reply = chat.answer(eng, run_id, body)
            span.update(output=reply.reply)
            return reply
    except RuntimeError as err:  # no Mistral key, or the agent gave up (steps, budget)
        missing_key = "MISTRAL_API_KEY" in str(err)
        raise HTTPException(503 if missing_key else 502, str(err)) from None
