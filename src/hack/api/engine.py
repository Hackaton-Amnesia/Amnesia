"""Real engine: orchestrates a run, stops at the two human checkpoints, traces everything.

    forecasting -> state_planning -> awaiting_state_approval
                -> supervising -> awaiting_supervisor_approval -> done

Runs and actions are stored through a Store (ClickHouse, or memory in tests). The forecast
pipeline and the agents are reached through Ports, which fall back to stubs while the
corresponding lots are not merged (see ports.py). One Langfuse trace per run.
"""

import logging
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, date, datetime
from typing import Any

from hack.api.evals import evaluate
from hack.api.mock import DEFAULT_AS_OF, STORES
from hack.api.models import Action, DecisionIn, Forecast, Run, StateReport, TimelineStep
from hack.api.ports import Ports
from hack.harness.pricing import cost_usd

log = logging.getLogger("hack.api")
AUTOMATIC = {"forecasting", "state_planning", "supervising"}


def _now() -> datetime:
    return datetime.now(UTC)


class Tracer:
    """One Langfuse trace per run, even though a run spans threads and human pauses."""

    def __init__(self) -> None:
        from hack.tracing import langfuse, propagate_attributes

        self.langfuse, self.propagate = langfuse, propagate_attributes

    def new_trace(self, run_id: str) -> tuple[str, str | None]:
        trace_id = self.langfuse.create_trace_id(seed=run_id)
        return trace_id, self.langfuse.get_trace_url(trace_id=trace_id)

    @contextmanager
    def span(self, run: Run, name: str, as_type: str = "span", **fields: Any) -> Iterator[Any]:
        with (
            self.langfuse.start_as_current_observation(
                trace_context={"trace_id": run.trace_id}, name=name, as_type=as_type, **fields
            ) as span,
            self.propagate(
                session_id=run.run_id,
                trace_name=f"run:{run.run_id}",
                # Réel ou démonstration, filtrable en un clic dans Langfuse.
                tags=["amnesia", *(f"{k}:{v}" for k, v in sorted(run.stages.items()))],
            ),
        ):
            yield span

    def score(self, run: Run, name: str, value: float | str, comment: str = "") -> None:
        kind = "NUMERIC" if isinstance(value, (int, float)) else "CATEGORICAL"
        self.langfuse.create_score(
            trace_id=run.trace_id, name=name, value=value, data_type=kind, comment=comment
        )


class RealEngine:
    name = "real"

    @property
    def kpis(self) -> Any:
        return self.ports.kpis

    def usage(self, run_id: str) -> dict[str, dict]:
        return self.store.usage_by_agent(run_id)

    def trace_graph(self, run: Run) -> dict:
        """The real Langfuse tree when it can be read, else the timeline."""
        from hack.api import views

        cached = self._traces.get(run.run_id)
        if cached:
            return cached
        try:
            observations = views.fetch_observations(run.trace_id)
        except Exception as err:  # noqa: BLE001 - Langfuse being slow must not break the page
            log.warning("trace %s not readable from Langfuse: %s", run.trace_id, err)
            observations = []
        if not observations:
            return views.timeline_trace(run)
        graph = views.langfuse_trace(run, observations)
        if run.status in ("done", "failed"):
            self._traces[run.run_id] = graph
        return graph

    def observation(self, run: Run, observation_id: str) -> dict:
        """What one node of the trace received and produced, read from Langfuse."""
        from hack.api import views

        found = self._io(run, observation_id)
        if found:
            return views.observation_detail(run, found)
        return views.timeline_detail(run, observation_id)  # LookupError when unknown

    def _io(self, run: Run, observation_id: str) -> dict | None:
        """Input and output of one observation, kept ten seconds between clicks."""
        from hack.api import views

        key = (run.run_id, observation_id)
        at, cached = self._ios.get(key, (0.0, None))
        if cached and time.monotonic() - at < 10:
            return cached
        try:
            got = views.fetch_observations(run.trace_id, io=True, observation_id=observation_id)
        except Exception as err:  # noqa: BLE001 - Langfuse being slow must not break the page
            log.warning("trace %s not readable from Langfuse: %s", run.trace_id, err)
            return cached
        found = next((o for o in got if o.get("id") == observation_id), None)
        if found:
            self._ios[key] = (time.monotonic(), found)
        return found

    def rerun(self, run_id: str, agent: str, model: str) -> dict:
        raise NotImplementedError(
            "relance indisponible sur le moteur réel : le modèle se règle par MISTRAL_LARGE_MODEL"
        )

    def __init__(
        self, store: Any, ports: Ports, tracer: Tracer | None = None, inline: bool = False
    ):
        self.store, self.ports, self.tracer, self.inline = store, ports, tracer or Tracer(), inline
        self._runs: dict[str, Run] = {}
        self._traces: dict[str, dict] = {}
        self._ios: dict[tuple[str, str], tuple[float, dict]] = {}
        self._lock = threading.RLock()
        self._pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="run")
        self._agents = ThreadPoolExecutor(max_workers=3, thread_name_prefix="agent")
        store.init()
        for run in store.load_runs():
            if run.status in AUTOMATIC:  # the server stopped while this run was working
                run.status, run.error = "failed", "interrompue par un redémarrage du serveur"
            self._runs[run.run_id] = run

    # ---------- interface used by the routes ----------

    def create_run(self, as_of: date | None, states: list[str] | None) -> Run:
        now, run_id = _now(), uuid.uuid4().hex[:8]
        trace_id, trace_url = self.tracer.new_trace(run_id)
        run = Run(
            run_id=run_id, as_of=as_of or DEFAULT_AS_OF, status="forecasting", created_at=now,
            updated_at=now, states={s: StateReport(state=s, summary="") for s in states or list(STORES)},
            trace_id=trace_id, langfuse_trace_url=trace_url, stages=dict(self.ports.stages),
            mock="stub" in self.ports.stages.values(),
        )  # fmt: skip
        with self._lock:
            self._runs[run_id] = run
        self._save(run)
        self._submit(self._forecast_then_states, run)
        return self.get_run(run_id)

    def get_run(self, run_id: str) -> Run:
        run = self._runs[run_id]
        if run.status != "forecasting":
            self._refresh(run)
        return run

    def list_runs(self) -> list[Run]:
        return sorted(self._runs.values(), key=lambda r: r.created_at, reverse=True)

    def latest_done(self) -> Run | None:
        done = next((r for r in self.list_runs() if r.status == "done"), None)
        return self.get_run(done.run_id) if done else None

    def forecast(self, run_id: str, series_id: str, horizon_days: int) -> Forecast:
        return self.ports.series(run_id, series_id, self._runs[run_id].as_of, horizon_days)

    def decide(self, action_id: str, body: DecisionIn) -> Action:
        current = self.store.get_action(action_id)  # KeyError -> 404
        run = self._runs[current.run_id]
        expected = f"awaiting_{current.stage}_approval"
        if current.status == "pending" and run.status != expected:
            raise ValueError(f"action not open for decision: run is {run.status}, not {expected}")
        with self._lock:
            action = self.store.decide(action_id, decision=body.decision, by=body.by, qty=body.qty)
            self.tracer.score(
                run, "hil_decision", body.decision, f"{action.kind} {action.item_id} par {body.by}"
            )
            self._refresh(run)
            stage = "state" if run.status == "awaiting_state_approval" else "supervisor"
            if run.status.startswith("awaiting") and self._all_decided(run, stage):
                self._close_step(run, f"{stage}_approval")
                if stage == "state":
                    run.status = "supervising"
                    self._save(run)
                    self._submit(self._supervisor, run)
                else:
                    self._finish(run)
        return action

    # ---------- stages ----------

    def _forecast_then_states(self, run: Run) -> None:
        states = list(run.states)
        step = self._open_step(run, "forecast", "forecast_pipeline")
        self.ports.kpis.prepare(run.as_of)
        with self.tracer.span(
            run, "forecast", input={"as_of": str(run.as_of), "states": states}
        ) as span:
            out = self.ports.forecast(run.run_id, run.as_of, states)
            span.update(output={"alerts": len(out.alerts), "summary": out.summary})
        run.alerts, run.backtest = out.alerts, out.backtest
        if out.backtest:  # the only place forecast scores are posted (not forecast/run.py)
            self._score_backtest(run)
        self._close_step(run, step.step, out.summary, span)

        run.status = "state_planning"
        self._save(run)
        steps = {s: self._open_step(run, f"state_{s}", f"state_agent_{s}") for s in states}

        def one(state: str) -> StateReport:
            with self.tracer.span(
                run, f"state_{state}", as_type="agent", input={"state": state}
            ) as span:
                report = self.ports.state(run.run_id, state, run.as_of, self.store)
                span.update(output=report.model_dump())
            self._close_step(run, steps[state].step, report.summary, span)
            return report

        reports = [one(s) for s in states] if self.inline else list(self._agents.map(one, states))
        run.states = dict(zip(states, reports, strict=True))
        self._refresh(run)
        evaluate(self.tracer, run, "state")
        for state, report in run.states.items():
            report.alerts = report.alerts or [a for a in run.alerts if a.state_id == state]
        if self._all_decided(run, "state"):  # nothing to approve: go straight to the supervisor
            run.status = "supervising"
            self._save(run)
            self._supervisor(run)
            return
        self._open_step(
            run, "state_approval", "human", waiting=True,
            summary="Validation des transferts par les responsables d'État",
        )  # fmt: skip
        run.status = "awaiting_state_approval"
        self._save(run)

    def _supervisor(self, run: Run) -> None:
        step = self._open_step(run, "supervisor", "supervisor")
        with self.tracer.span(
            run, "supervisor", as_type="agent", input={"states": list(run.states)}
        ) as span:
            report = self.ports.supervisor(run.run_id, list(run.states), self.store)
            span.update(output=report.model_dump())
        run.supervisor = report
        self._close_step(run, step.step, report.summary, span)
        self._refresh(run)
        evaluate(self.tracer, run, "supervisor")
        if self._all_decided(run, "supervisor"):
            self._finish(run)
            return
        self._open_step(
            run, "supervisor_approval", "human", waiting=True,
            summary="Validation des commandes par le responsable national",
        )  # fmt: skip
        run.status = "awaiting_supervisor_approval"
        self._save(run)

    # ---------- helpers ----------

    def _score_backtest(self, run: Run) -> None:
        bt = run.backtest
        if bt is None:
            return
        note = f"{bt.n_series} séries, horizon {bt.horizon_days} j, fenêtre jamais vue"
        for name, value in (
            ("mase", bt.mase),
            ("wql", bt.wql),
            ("coverage_80", bt.coverage_80),
            ("naive_mase", bt.naive_mase),
        ):
            self.tracer.score(run, name, value, note)
        if bt.naive_mase > 0:  # below 1 = Timestral beats the seasonal-naive baseline
            self.tracer.score(run, "mase_vs_naive", round(bt.mase / bt.naive_mase, 4), note)

    def _finish(self, run: Run) -> None:
        """Close the run: aggregate human decisions and cost as run scores."""
        self._refresh(run)
        decided = [a for a in run.actions if a.kind != "briefing" and a.decision is not None]
        if decided:
            counts = {
                d: sum(a.decision == d for a in decided) for d in ("approve", "edit", "reject")
            }
            comment = (
                f"{len(decided)} décisions : {counts['approve']} approuvées, "
                f"{counts['edit']} modifiées, {counts['reject']} refusées"
            )
            self.tracer.score(
                run, "hil_approval_rate", round(counts["approve"] / len(decided), 4), comment
            )
        tokens = sum(s.tokens_in + s.tokens_out for s in run.timeline)
        self.tracer.score(
            run, "cost_usd", run.cost_usd, f"{tokens} tokens, tarifs publics Mistral (estimation)"
        )
        run.status = "done"
        self._save(run)

    def _submit(self, fn: Callable[[Run], None], run: Run) -> None:
        def guarded() -> None:
            try:
                fn(run)
            except Exception as err:
                log.exception("run %s failed", run.run_id)
                run.status, run.error = "failed", f"{type(err).__name__}: {err}"
                self._save(run)

        guarded() if self.inline else self._pool.submit(guarded)

    def _refresh(self, run: Run) -> None:
        """Actions, token usage and cost, read back from the store."""
        run.actions = self.store.list_actions(run.run_id)
        usage, total = self.store.usage_by_agent(run.run_id), 0.0
        for step in run.timeline:
            used = usage.get(step.agent)
            if used:
                step.tokens_in, step.tokens_out = used["tokens_in"], used["tokens_out"]
                step.model = used["model"]
                step.cost_usd = cost_usd(used["model"], step.tokens_in, step.tokens_out) or 0.0
                total += step.cost_usd
        run.cost_usd, run.updated_at = round(total, 6), _now()
        self._refresh_impact(run)

    def _refresh_impact(self, run: Run) -> None:
        """Impact des actions approuvées, et ratés du backtest pour les runs plus anciens."""
        from hack.api import impact
        from hack.api.ports import read_backtest
        from hack.api.store import ClickHouseStore

        on_db = isinstance(self.store, ClickHouseStore)
        if on_db and run.backtest and run.backtest.misses is None:
            try:  # run écrit avant le calcul des ratés : on les relit une fois
                fresh = read_backtest(run.run_id)
                run.backtest.misses = fresh.misses if fresh else None
            except Exception as err:  # noqa: BLE001 - la page doit répondre quand même
                log.warning("ratés du backtest illisibles pour %s : %s", run.run_id, err)
        run.impact = impact.compute_impact(run, impact.clickhouse_prices if on_db else None)

    @staticmethod
    def _all_decided(run: Run, stage: str) -> bool:
        return all(a.status != "pending" for a in run.actions if a.stage == stage)

    def _open_step(
        self, run: Run, step: str, agent: str, waiting: bool = False, summary: str = ""
    ) -> TimelineStep:
        entry = TimelineStep(
            step=step, agent=agent, started_at=_now(), summary=summary,
            status="waiting_human" if waiting else "running",
        )  # fmt: skip
        with self._lock:
            run.timeline.append(entry)
        return entry

    def _close_step(self, run: Run, step: str, summary: str = "", span: Any = None) -> None:
        span_id = getattr(span, "id", None)
        for entry in run.timeline:
            if entry.step == step and entry.status != "done":
                entry.status = "done"
                if span_id and run.langfuse_trace_url:
                    entry.langfuse_url = f"{run.langfuse_trace_url}?observation={span_id}"
                entry.duration_ms = int((_now() - entry.started_at).total_seconds() * 1000)
                entry.summary = summary or entry.summary

    def _save(self, run: Run) -> None:
        run.updated_at = _now()
        self.store.save_run(run)
