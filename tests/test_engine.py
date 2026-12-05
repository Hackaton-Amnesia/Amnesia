"""Real engine, tested offline: memory store, stub ports, no tracing, stages run inline."""

from contextlib import contextmanager
from datetime import date

import pytest

from hack.api.engine import RealEngine
from hack.api.models import DecisionIn, Run, StateReport, SupervisorReport
from hack.api.ports import ForecastOutcome, Ports
from hack.api.store import MemoryStore


class NullTracer:
    def __init__(self):
        self.scores = []

    def new_trace(self, run_id):
        return f"trace-{run_id}", f"https://langfuse.test/trace-{run_id}"

    @contextmanager
    def span(self, run, name, as_type="span", **fields):
        class Span:
            def update(self, **kw):
                pass

        yield Span()

    def score(self, run, name, value, comment=""):
        self.scores.append((name, value))


def make(ports=None, store=None):
    tracer = NullTracer()
    engine = RealEngine(
        store or MemoryStore(), ports or Ports(forecast="stub", agents="stub"), tracer, inline=True
    )
    return engine, tracer


def decide_all(engine, run, stage, decision="approve", **kw):
    for a in [a for a in run.actions if a.stage == stage and a.status == "pending"]:
        engine.decide(a.action_id, DecisionIn(decision=decision, by="test", **kw))


def test_run_stops_at_both_checkpoints_and_says_what_is_stubbed():
    engine, tracer = make()
    run = engine.create_run(date(2016, 4, 24), ["TX"])
    assert run.status == "awaiting_state_approval"
    assert run.stages == {"forecast": "stub", "agents": "stub"} and run.mock is True
    assert run.backtest is None, "a stub must not invent an accuracy figure"
    assert run.supervisor is None and {a.kind for a in run.actions} == {"transfer"}
    assert run.langfuse_trace_url.endswith(run.run_id)

    decide_all(engine, run, "state")
    run = engine.get_run(run.run_id)
    assert run.status == "awaiting_supervisor_approval"
    decide_all(engine, run, "supervisor")
    run = engine.get_run(run.run_id)
    assert run.status == "done"
    assert [s.step for s in run.timeline] == [
        "forecast",
        "state_TX",
        "state_approval",
        "supervisor",
        "supervisor_approval",
    ]
    assert all(s.status == "done" and s.duration_ms is not None for s in run.timeline)
    assert [name for name, _ in tracer.scores].count("hil_decision") == len(run.actions)
    assert engine.latest_done().run_id == run.run_id


def test_edit_and_reject_are_recorded_and_a_refused_transfer_becomes_an_order():
    engine, _ = make()
    run = engine.create_run(None, ["TX"])
    first, second = run.actions
    edited = engine.decide(first.action_id, DecisionIn(decision="edit", by="Maria", qty=200))
    assert (edited.status, edited.qty_decided, edited.decision, edited.decided_by) == (
        "executed_sandbox",
        200,
        "edit",
        "Maria",
    )
    assert engine.get_run(run.run_id).status == "awaiting_state_approval", (
        "one action is still pending"
    )
    with pytest.raises(ValueError, match="already decided"):
        engine.decide(first.action_id, DecisionIn(decision="reject", by="Maria"))
    with pytest.raises(ValueError, match="qty is required"):
        engine.decide(second.action_id, DecisionIn(decision="edit", by="Maria"))
    engine.decide(second.action_id, DecisionIn(decision="reject", by="Maria"))
    run = engine.get_run(run.run_id)
    orders = [a for a in run.actions if a.kind == "order"]
    assert any(o.item_id == second.item_id and o.store_id == second.to_store for o in orders)
    with pytest.raises(KeyError):
        engine.decide("nope", DecisionIn(decision="approve", by="x"))


def test_a_failing_stage_marks_the_run_failed_with_the_reason():
    ports = Ports(forecast="stub", agents="stub")

    def boom(run_id, as_of, states):
        raise RuntimeError("Timestral indisponible")

    ports.forecast = boom
    engine, _ = make(ports)
    run = engine.create_run(None, None)
    assert run.status == "failed" and "Timestral indisponible" in run.error


def test_real_ports_are_called_with_the_contract_and_their_output_is_used():
    ports, calls = Ports(forecast="stub", agents="stub"), []
    ports.stages = {"forecast": "real", "agents": "real"}
    ports.forecast = lambda run_id, as_of, states: ForecastOutcome([], None, "ok")

    def state(run_id, state, as_of, store):
        calls.append(state)
        store.propose(
            run_id=run_id,
            kind="transfer",
            rationale="besoin",
            payload={"item_id": "HOBBIES_1_001", "from_store": f"{state}_1", "to_store": f"{state}_2",
                     "qty_median": 10, "qty_q90": 14, "forecast_id": "f1", "reliability": "reliable",
                     "proposed_by": f"state_agent_{state}"},
        )  # fmt: skip
        return StateReport(state=state, summary=f"un transfert en {state}")

    def supervisor(run_id, states, store):
        calls.append("supervisor")
        return SupervisorReport(summary="rien à commander")

    ports.state, ports.supervisor = state, supervisor
    engine, _ = make(ports)
    run = engine.create_run(None, None)
    assert sorted(calls) == ["CA", "TX", "WI"], "the supervisor waits for the human"
    assert run.mock is False and run.stages == {"forecast": "real", "agents": "real"}
    first = run.actions[0]
    assert (first.state_id, first.cat_id, first.series_id) == (
        "CA",
        "HOBBIES",
        "HOBBIES_1_001_CA_2",
    )
    decide_all(engine, run, "state")
    assert calls[-1] == "supervisor" and engine.get_run(run.run_id).status == "done"


def test_run_without_any_action_goes_straight_to_done():
    ports = Ports(forecast="stub", agents="stub")
    ports.state = lambda run_id, state, as_of, store: StateReport(state=state, summary="rien")
    ports.supervisor = lambda run_id, states, store: SupervisorReport(summary="rien à commander")
    engine, _ = make(ports)
    run = engine.create_run(None, ["WI"])
    assert run.status == "done" and run.mock is True and run.actions == []


def test_runs_survive_a_restart_and_interrupted_ones_are_flagged():
    store = MemoryStore()
    engine, _ = make(store=store)
    waiting = engine.create_run(None, ["TX"])
    stuck = Run.model_validate_json(waiting.model_dump_json())
    stuck.run_id, stuck.status = "stuck", "supervising"
    store.save_run(stuck)

    restarted, _ = make(store=store)
    assert restarted.get_run(waiting.run_id).status == "awaiting_state_approval"
    assert (
        restarted.get_run("stuck").status == "failed"
        and "redémarrage" in restarted.get_run("stuck").error
    )
    decide_all(restarted, restarted.get_run(waiting.run_id), "state")
    assert restarted.get_run(waiting.run_id).status == "awaiting_supervisor_approval"


def test_a_decision_outside_its_stage_is_refused():
    ports = Ports(forecast="stub", agents="stub")
    stub_state = ports.state

    def state_with_an_early_order(run_id, state, as_of, store):
        store.propose(run_id=run_id, kind="order", rationale="trop tôt",
                      payload={"item_id": "FOODS_3_090", "store_id": f"{state}_1", "qty_median": 5, "qty_q90": 7})  # fmt: skip
        return stub_state(run_id, state, as_of, store)

    ports.state = state_with_an_early_order
    engine, _ = make(ports)
    run = engine.create_run(None, ["TX"])
    assert run.status == "awaiting_state_approval"
    order = next(a for a in run.actions if a.kind == "order")
    with pytest.raises(ValueError, match="not open for decision"):
        engine.decide(order.action_id, DecisionIn(decision="approve", by="x"))
    decide_all(engine, run, "state")
    assert engine.get_run(run.run_id).status == "awaiting_supervisor_approval"
    engine.decide(order.action_id, DecisionIn(decision="approve", by="x"))


def test_a_supervisor_briefing_is_shown_acknowledged_and_draws_no_flow():
    from hack.api import views
    from hack.api.kpis import NoKpis

    ports = Ports(forecast="stub", agents="stub")
    ports.state = lambda run_id, state, as_of, store: StateReport(state=state, summary="rien")

    def supervisor(run_id, states, store):
        note = {
            "texte": "Deux commandes, 12 400 $ en jeu.",
            "commandes": [],
            "argent_en_jeu_total": 12400,
        }
        store.propose(run_id=run_id, kind="briefing", payload=note, rationale="briefing")
        return SupervisorReport(
            summary="ok", briefing="Deux commandes.", budget={"total": 50000, "synthetic": True}
        )

    ports.supervisor = supervisor
    engine, _ = make(ports)
    run = engine.create_run(None, ["TX"])
    assert run.status == "awaiting_supervisor_approval", "an unread briefing keeps the run open"
    note = run.actions[0]
    assert (note.kind, note.stage, note.reason) == (
        "briefing",
        "supervisor",
        "Deux commandes, 12 400 $ en jeu.",
    )
    assert note.payload["argent_en_jeu_total"] == 12400
    assert run.supervisor.model_dump()["budget"] == {"total": 50000, "synthetic": True}
    assert views.flow_graph(run, NoKpis())["edges"] == []
    acknowledged = engine.decide(note.action_id, DecisionIn(decision="approve", by="Maria"))
    assert acknowledged.status == "approved" and engine.get_run(run.run_id).status == "done"


def test_approving_a_capped_transfer_keeps_its_median_not_zero():
    ports = Ports(forecast="stub", agents="stub")

    def state(run_id, state, as_of, store):
        # as the agents lot produces them: the source store cannot cover the q90 case
        store.propose(run_id=run_id, kind="transfer", rationale="besoin",
                      payload={"item_id": "HOUSEHOLD_1_110", "from_store": "TX_1", "to_store": "TX_2",
                               "qty_median": 132, "qty_q90": 0})  # fmt: skip
        return StateReport(state=state, summary="un transfert")

    ports.state = state
    ports.supervisor = lambda run_id, states, store: SupervisorReport(summary="rien")
    engine, _ = make(ports)
    run = engine.create_run(None, ["TX"])
    approved = engine.decide(run.actions[0].action_id, DecisionIn(decision="approve", by="Maria"))
    assert approved.qty_decided == 132
