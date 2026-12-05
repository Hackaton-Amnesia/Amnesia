"""Mock engine: realistic fake runs, no ClickHouse, no Mistral, no Timestral.

Lets the web UI be built before the real pipeline and agents exist. A run walks through the
same statuses as a real one and stops at the same two human checkpoints.
HACK_MOCK_STEP_SECONDS sets how long each automatic phase lasts (default 3).
"""

import math
import os
import random
import uuid
import zlib
from datetime import UTC, date, datetime, timedelta

from hack.api.impact import compute_impact
from hack.api.kpis import MockKpis
from hack.api.models import (
    Action,
    Alert,
    BacktestSummary,
    BacktestWindow,
    DecisionIn,
    Fan,
    Forecast,
    Need,
    Points,
    Run,
    StateReport,
    SupervisorReport,
    TimelineStep,
)

DEFAULT_AS_OF = date(2016, 4, 24)
STORES = {
    "CA": ["CA_1", "CA_2", "CA_3", "CA_4"],
    "TX": ["TX_1", "TX_2", "TX_3"],
    "WI": ["WI_1", "WI_2", "WI_3"],
}

# (item, from, to, qty_median, qty_q90, reliability, days_to_stockout)
TRANSFERS = {
    "CA": [
        ("HOUSEHOLD_1_118", "CA_1", "CA_3", 310, 420, "reliable", 9),
        ("HOBBIES_1_048", "CA_4", "CA_2", 85, 130, "watch", 12),
    ],
    "TX": [
        ("HOUSEHOLD_1_334", "TX_1", "TX_3", 240, 330, "reliable", 6),
        ("HOBBIES_1_234", "TX_2", "TX_3", 60, 95, "unreliable", 14),
    ],
    "WI": [("HOUSEHOLD_2_071", "WI_2", "WI_1", 150, 210, "reliable", 11)],
}
# (item, store, qty_median, qty_q90, reliability, days_to_stockout). FOODS is never transferred.
NEEDS = {
    "CA": [
        ("FOODS_3_090", "CA_3", 900, 1180, "reliable", 4),
        ("FOODS_3_586", "CA_1", 520, 700, "watch", 7),
    ],
    "TX": [
        ("FOODS_3_090", "TX_3", 640, 860, "reliable", 5),
        ("FOODS_2_360", "TX_2", 210, 320, "watch", 9),
    ],
    "WI": [("FOODS_3_252", "WI_3", 480, 650, "reliable", 8)],
}


def _now() -> datetime:
    return datetime.now(UTC)


def _step_seconds() -> float:
    return float(os.getenv("HACK_MOCK_STEP_SECONDS", "3"))


def _cat(item_id: str) -> str:
    return item_id.split("_")[0]


class MockEngine:
    name = "mock"
    kpis = MockKpis()

    def usage(self, run_id: str) -> dict[str, dict]:
        run = self._runs[run_id]
        return {s.agent: {"model": "mistral-large-4"} for s in run.timeline if s.tokens_in}

    def trace_graph(self, run: Run) -> dict:
        from hack.api.views import timeline_trace

        return timeline_trace(run)

    def observation(self, run: Run, observation_id: str) -> dict:
        from hack.api.views import timeline_detail

        return timeline_detail(run, observation_id)

    def rerun(self, run_id: str, agent: str, model: str) -> dict:
        """Pretend to run one agent again on another model: new cost, same summary."""
        from hack.api.views import agent_calls
        from hack.harness.pricing import cost_usd

        call = next(
            c for c in agent_calls(self.get_run(run_id), self.usage(run_id)) if c["agent"] == agent
        )
        cost = cost_usd(model, call["tokens_in"], call["tokens_out"]) or 0.0
        return {**call, "model": model, "cost_usd": cost, "status": "done"}

    def __init__(self) -> None:
        self._runs: dict[str, Run] = {}
        self._marks: dict[str, dict[str, datetime]] = {}  # run_id -> phase -> when it ended
        self._seed_done_run()

    # ---------- public interface (same as the real engine) ----------

    def create_run(self, as_of: date | None, states: list[str] | None) -> Run:
        run = self._new_run(as_of or DEFAULT_AS_OF, states or list(STORES))
        self._runs[run.run_id] = run
        self._marks[run.run_id] = {}
        return self._advance(run)

    def get_run(self, run_id: str) -> Run:
        return self._advance(self._runs[run_id])

    def list_runs(self) -> list[Run]:
        return sorted(
            (self._advance(r) for r in self._runs.values()),
            key=lambda r: r.created_at,
            reverse=True,
        )

    def latest_done(self) -> Run | None:
        return next((r for r in self.list_runs() if r.status == "done"), None)

    def decide(self, action_id: str, body: DecisionIn) -> Action:
        for run in self._runs.values():
            self._advance(run)
            for action in run.actions:
                if action.action_id == action_id:
                    return self._apply(run, action, body)
        raise KeyError(action_id)

    def forecast(self, run_id: str, series_id: str, horizon_days: int) -> Forecast:
        run = self._runs[run_id]
        return _fake_forecast(series_id, run.as_of, horizon_days)

    # ---------- state machine ----------

    def _new_run(self, as_of: date, states: list[str]) -> Run:
        now = _now()
        run_id = uuid.uuid4().hex[:8]
        return Run(
            run_id=run_id,
            as_of=as_of,
            status="forecasting",
            created_at=now,
            updated_at=now,
            states={s: StateReport(state=s, summary="") for s in states},
            mock=True,
            langfuse_trace_url="https://cloud.langfuse.com",
        )

    def _advance(self, run: Run) -> Run:
        """Move the run as far as elapsed time and human decisions allow."""
        marks, step, now = self._marks[run.run_id], timedelta(seconds=_step_seconds()), _now()
        if run.status == "forecasting" and now >= run.created_at + step:
            marks["forecast"] = run.created_at + step
            self._fill_forecast(run)
            run.status = "state_planning"
        if run.status == "state_planning" and now >= marks["forecast"] + step:
            marks["state_planning"] = marks["forecast"] + step
            self._fill_states(run)
            run.status = "awaiting_state_approval"
        if run.status == "awaiting_state_approval" and self._all_decided(run, "state"):
            marks.setdefault("state_approval", now)
            run.status = "supervising"
        if run.status == "supervising" and now >= marks["state_approval"] + step:
            marks["supervising"] = marks["state_approval"] + step
            self._fill_supervisor(run)
            run.status = "awaiting_supervisor_approval"
        if run.status == "awaiting_supervisor_approval" and self._all_decided(run, "supervisor"):
            marks.setdefault("supervisor_approval", now)
            run.status = "done"
        run.timeline = self._timeline(run, now)
        run.cost_usd = round(sum(s.cost_usd for s in run.timeline), 4)
        run.impact = compute_impact(run)  # sans prix : aucun prix n'est inventé
        run.updated_at = now
        return run

    @staticmethod
    def _all_decided(run: Run, stage: str) -> bool:
        return all(a.status != "pending" for a in run.actions if a.stage == stage)

    def _apply(self, run: Run, action: Action, body: DecisionIn) -> Action:
        if action.status != "pending":
            raise ValueError(f"action already decided: {action.status}")
        expected = f"awaiting_{action.stage}_approval"
        if run.status != expected:
            raise ValueError(f"action not open for decision: run is {run.status}, not {expected}")
        if body.decision == "edit" and body.qty is None:
            raise ValueError("qty is required when decision = edit")
        action.decision, action.decided_by, action.decided_at = body.decision, body.by, _now()
        if body.decision == "reject":
            action.status = "rejected"
        else:
            action.qty_decided = body.qty if body.decision == "edit" else action.qty_q90
            action.status = "executed_sandbox"  # approved, then "executed" in the sandbox only
        self._advance(run)
        return action

    # ---------- fake content ----------

    def _fill_forecast(self, run: Run) -> None:
        n_series = 70 + 50 * 3 * sum(len(STORES[s]) for s in run.states)
        run.backtest = BacktestSummary(
            horizon_days=28, n_series=n_series, mase=0.81, wql=0.142, coverage_80=0.77
        )
        for state in run.states:
            for item, _src, dst, _m, _q, rel, days in TRANSFERS[state]:
                run.alerts.append(_alert(state, dst, item, days, rel))
            for item, store, _m, _q, rel, days in NEEDS[state]:
                run.alerts.append(_alert(state, store, item, days, rel))
        run.alerts.sort(key=lambda a: a.days_to_stockout)

    def _fill_states(self, run: Run) -> None:
        for state, report in run.states.items():
            for item, src, dst, med, q90, rel, days in TRANSFERS[state]:
                caution = (
                    " Prévision peu fiable sur ce produit : quantité prudente, à vérifier."
                    if rel == "unreliable"
                    else ""
                )
                action = Action(
                    action_id=str(uuid.uuid4()),
                    run_id=run.run_id,
                    kind="transfer",
                    stage="state",
                    state_id=state,
                    item_id=item,
                    cat_id=_cat(item),
                    series_id=f"{item}_{dst}",
                    from_store=src,
                    to_store=dst,
                    qty_median=med,
                    qty_q90=q90,
                    forecast_id=str(uuid.uuid4()),
                    reliability=rel,
                    proposed_by=f"state_agent_{state}",
                    reason=f"{dst} sera en rupture dans {days} jours ; {src} a plus de 40 jours de stock.{caution}",
                )
                run.actions.append(action)
                report.transfers.append(action.action_id)
            report.alerts = [a for a in run.alerts if a.state_id == state]
            report.unmet_needs = [
                Need(store_id=s, item_id=i, qty_median=m, qty_q90=q)
                for i, s, m, q, _r, _d in NEEDS[state]
            ]
            report.summary = (
                f"{len(report.alerts)} ruptures prévues sous 14 jours dans {len(STORES[state])} magasins. "
                f"{len(report.transfers)} transferts proposés entre magasins ; "
                f"{len(report.unmet_needs)} besoins en alimentaire à commander (pas de transfert, chaîne du froid)."
            )

    def _fill_supervisor(self, run: Run) -> None:
        orders: list[Action] = []
        for state in run.states:
            for item, store, med, q90, rel, days in NEEDS[state]:
                orders.append(
                    _order(
                        run,
                        state,
                        item,
                        store,
                        med,
                        q90,
                        rel,
                        f"Rupture prévue dans {days} jours ; alimentaire, donc commande fournisseur.",
                    )
                )
        refused = [a for a in run.actions if a.kind == "transfer" and a.status == "rejected"]
        for t in refused:  # the supervisor covers what the refused transfers left open
            orders.append(
                _order(
                    run,
                    t.state_id,
                    t.item_id,
                    t.to_store or "",
                    t.qty_median,
                    t.qty_q90,
                    t.reliability,
                    f"Transfert depuis {t.from_store} refusé par {t.decided_by} : le besoin reste ouvert.",
                )
            )
        run.actions.extend(orders)
        run.supervisor = SupervisorReport(
            summary=f"{len(orders)} commandes fournisseur proposées pour {len(run.states)} États.",
            orders=[o.action_id for o in orders],
            notes=f"{len(refused)} transfert(s) refusé(s) repris en commande."
            if refused
            else "Tous les transferts décidés ont été pris en compte.",
        )

    def _timeline(self, run: Run, now: datetime) -> list[TimelineStep]:
        marks = self._marks[run.run_id]
        steps: list[TimelineStep] = []

        def add(
            step: str,
            agent: str,
            start: datetime,
            end_key: str | None,
            summary: str,
            human: bool = False,
            **usage: float,
        ) -> None:
            end = marks.get(end_key) if end_key else None
            steps.append(
                TimelineStep(
                    step=step,
                    agent=agent,
                    started_at=start,
                    summary=summary,
                    status="done" if end else ("waiting_human" if human else "running"),
                    duration_ms=int((end - start).total_seconds() * 1000) if end else None,
                    **(usage if end else {}),
                )
            )

        add(
            "forecast",
            "forecast_pipeline",
            run.created_at,
            "forecast",
            "SQL ClickHouse, Timestral-123M, backtest sur 28 jours",
        )
        if "forecast" in marks:
            for state in run.states:
                add(
                    f"state_{state}",
                    f"state_agent_{state}",
                    marks["forecast"],
                    "state_planning",
                    f"Signaux de {state}, transferts proposés",
                    tokens_in=4200,
                    tokens_out=650,
                    cost_usd=0.0131,
                )
        if "state_planning" in marks:
            add(
                "state_approval",
                "human",
                marks["state_planning"],
                "state_approval",
                "Validation des transferts par les responsables d'État",
                human=True,
            )
        if "state_approval" in marks:
            add(
                "supervisor",
                "supervisor",
                marks["state_approval"],
                "supervising",
                "Arbitrage des commandes fournisseur",
                tokens_in=6100,
                tokens_out=900,
                cost_usd=0.0189,
            )
        if "supervising" in marks:
            add(
                "supervisor_approval",
                "human",
                marks["supervising"],
                "supervisor_approval",
                "Validation des commandes par le responsable national",
                human=True,
            )
        return steps

    def _seed_done_run(self) -> None:
        """A finished run available at startup, so GET /runs/latest always answers."""
        start = _now() - timedelta(minutes=10)
        run = self._new_run(DEFAULT_AS_OF, list(STORES))
        run.run_id, run.created_at = "demo", start
        self._runs["demo"], self._marks["demo"] = run, {}
        self._advance(run)
        for i, action in enumerate([a for a in run.actions if a.stage == "state"]):
            decision = "reject" if i == 3 else ("edit" if i == 0 else "approve")
            self._apply(
                run,
                action,
                DecisionIn(decision=decision, by="Maria", qty=350 if decision == "edit" else None),
            )
        self._marks["demo"]["state_approval"] = start + timedelta(seconds=40)
        self._advance(run)
        for action in [a for a in run.actions if a.stage == "supervisor"]:
            self._apply(run, action, DecisionIn(decision="approve", by="Ethan"))
        self._marks["demo"]["supervisor_approval"] = start + timedelta(seconds=90)
        self._advance(run)


def _alert(state: str, store: str, item: str, days: int, rel: str) -> Alert:
    return Alert(
        state_id=state,
        store_id=store,
        cat_id=_cat(item),
        item_id=item,
        series_id=f"{item}_{store}",
        days_to_stockout=days,
        reliability=rel,
    )


def _order(
    run: Run, state: str, item: str, store: str, med: float, q90: float, rel: str, reason: str
) -> Action:
    return Action(
        action_id=str(uuid.uuid4()),
        run_id=run.run_id,
        kind="order",
        stage="supervisor",
        state_id=state,
        item_id=item,
        cat_id=_cat(item),
        series_id=f"{item}_{store}",
        store_id=store,
        qty_median=med,
        qty_q90=q90,
        forecast_id=str(uuid.uuid4()),
        reliability=rel,
        proposed_by="supervisor",
        reason=reason,
    )


def _fake_forecast(series_id: str, as_of: date, horizon_days: int) -> Forecast:
    """Deterministic weekly-seasonal series: the same series_id always gives the same curve."""
    rng = random.Random(zlib.crc32(series_id.encode()))
    base, weekly = rng.uniform(8, 60), rng.uniform(0.15, 0.45)

    def level(d: date) -> float:
        return (
            base
            * (1 + weekly * math.sin(2 * math.pi * d.weekday() / 7))
            * (1 + 0.1 * math.sin(d.toordinal() / 58))
        )

    def noisy(d: date) -> float:
        return float(max(0, round(level(d) * rng.uniform(0.7, 1.3))))

    hist_days = [as_of - timedelta(days=i) for i in range(119, -1, -1)]
    history = Points(ts=hist_days, value=[noisy(d) for d in hist_days])
    back_days = hist_days[-28:]
    backtest = BacktestWindow(
        ts=back_days,
        actual=history.value[-28:],
        median=[round(level(d), 1) for d in back_days],
        q10=[round(level(d) * 0.72, 1) for d in back_days],
        q90=[round(level(d) * 1.3, 1) for d in back_days],
    )
    weekly_step = horizon_days > 28
    n, span = (13, 7) if weekly_step else (28, 1)
    if weekly_step:  # weekly forecast against weekly history: 17 full weeks ending at as_of
        days, values = hist_days[-119:], history.value[-119:]
        history = Points(
            ts=[days[i + 6] for i in range(0, 119, 7)],
            value=[sum(values[i : i + 7]) for i in range(0, 119, 7)],
        )
    fut = [as_of + timedelta(days=span * (i + 1)) for i in range(n)]
    med = [round(level(d) * span, 1) for d in fut]
    widen = [1 + 0.012 * i for i in range(n)]
    return Forecast(
        series_id=series_id,
        horizon_days=n * span,
        step="week" if weekly_step else "day",
        made_at=_now(),
        model_size="123M",
        forecast_id=str(uuid.UUID(int=zlib.crc32(series_id.encode()))),
        history=history,
        forecast=Fan(
            ts=fut,
            median=med,
            q10=[round(m * 0.72 / w, 1) for m, w in zip(med, widen, strict=True)],
            q90=[round(m * 1.3 * w, 1) for m, w in zip(med, widen, strict=True)],
        ),
        backtest=backtest,
    )
