"""HTTP API for the web UI. Contract: AGENTS.md section 5.4.

HACK_ENGINE=mock (default) serves realistic fake runs with no external dependency.
The real engine (pipeline + agents + ClickHouse + Langfuse) plugs in behind the same routes.
"""

import os
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from hack.api.mock import MockEngine
from hack.api.models import Action, DecisionIn, Forecast, Run, RunCreate, RunCreated, RunSummary

app = FastAPI(title="Amnesia API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@lru_cache(maxsize=1)
def engine() -> Any:
    name = os.getenv("HACK_ENGINE", "mock")
    if name == "mock":
        return MockEngine()
    if name == "real":
        from hack.api.engine import RealEngine
        from hack.api.ports import Ports
        from hack.api.store import ClickHouseStore

        return RealEngine(ClickHouseStore(), Ports())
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
