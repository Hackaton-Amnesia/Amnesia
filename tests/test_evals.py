"""Rule-based evaluator and run scores: pure functions and the engine with a recording tracer."""

from contextlib import contextmanager
from datetime import UTC, date, datetime

import pytest

from hack.api.engine import RealEngine
from hack.api.evals import check_action, evaluate
from hack.api.models import Action, BacktestSummary, DecisionIn, Run
from hack.api.ports import ForecastOutcome, Ports
from hack.api.store import MemoryStore


class NullTracer:
    """Records scores, traces nothing (same shape as the one in test_engine.py)."""

    def __init__(self):
        self.scores = []

    def new_trace(self, run_id):
        return f"trace-{run_id}", None

    @contextmanager
    def span(self, run, name, as_type="span", **fields):
        class Span:
            def update(self, **kw):
                pass

        yield Span()

    def score(self, run, name, value, comment=""):
        self.scores.append((name, value))


def make(ports=None):
    tracer = NullTracer()
    ports = ports or Ports(forecast="stub", agents="stub")
    return RealEngine(MemoryStore(), ports, tracer, inline=True), tracer


def decide_all(engine, run, stage):
    for a in [a for a in run.actions if a.stage == stage and a.status == "pending"]:
        engine.decide(a.action_id, DecisionIn(decision="approve", by="test"))


def action(**kw) -> Action:
    base = {
        "action_id": "a1", "run_id": "r", "kind": "transfer", "stage": "state", "state_id": "TX",
        "item_id": "HOBBIES_1_001", "cat_id": "HOBBIES", "series_id": "HOBBIES_1_001_TX_2",
        "from_store": "TX_1", "to_store": "TX_2", "qty_median": 10, "qty_q90": 14,
        "reason": "rupture prévue", "forecast_id": "f-123", "reliability": "reliable",
        "proposed_by": "state_agent_TX",
    }  # fmt: skip
    return Action(**{**base, **kw})


def test_compliant_transfer_has_no_violation():
    assert check_action(action()) == []


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"to_store": "CA_1"}, "R1_cross_state"),
        ({"cat_id": "FOODS", "item_id": "FOODS_3_090"}, "R1_food_transfer"),
        ({"forecast_id": "stub"}, "R5_no_forecast_id"),
        ({"forecast_id": ""}, "R5_no_forecast_id"),
        ({"qty_median": 20, "qty_q90": 14}, "Q_bounds"),
    ],
)
def test_each_rule_flags_its_violation(change, code):
    assert check_action(action(**change)) == [code]


def test_an_order_may_be_food_and_a_briefing_is_not_checked():
    order = action(kind="order", from_store=None, to_store=None, store_id="TX_1", cat_id="FOODS")
    assert check_action(order) == []
    assert check_action(action(kind="briefing", forecast_id="", qty_median=5, qty_q90=0)) == []


def test_evaluate_posts_compliance_and_one_violation_per_bad_action():
    now = datetime.now(UTC)
    run = Run(
        run_id="r", as_of=date(2016, 4, 24), status="awaiting_state_approval",
        created_at=now, updated_at=now, trace_id="t",
    )  # fmt: skip
    run.actions = [
        action(action_id="ok"),
        action(action_id="bad1", to_store="WI_1"),
        action(action_id="bad2", forecast_id="stub", qty_median=30),
        action(action_id="sup", stage="supervisor", kind="order", forecast_id="stub"),
    ]
    tracer = NullTracer()
    assert evaluate(tracer, run, "state") == pytest.approx(1 / 3, abs=1e-4)
    assert tracer.scores == [
        ("policy_violation", "R1_cross_state"),
        ("policy_violation", "R5_no_forecast_id"),
        ("policy_compliance", pytest.approx(0.3333)),
    ]
    assert evaluate(NullTracer(), run, "nothing") is None


def test_stub_run_is_scored_before_each_human_stop_and_at_done():
    engine, tracer = make()
    run = engine.create_run(date(2016, 4, 24), ["TX"])
    names = [n for n, _ in tracer.scores]
    # stubs write forecast_id "stub": compliance 0, on purpose
    assert ("policy_compliance", 0.0) in tracer.scores
    assert names.count("policy_violation") == len(run.actions)
    assert "hil_approval_rate" not in names, "not done yet"

    decide_all(engine, run, "state")
    run = engine.get_run(run.run_id)
    assert [n for n, _ in tracer.scores].count("policy_compliance") == 2
    first = next(a for a in run.actions if a.stage == "supervisor")
    engine.decide(first.action_id, DecisionIn(decision="reject", by="test"))
    decide_all(engine, run, "supervisor")
    assert engine.get_run(run.run_id).status == "done"
    scores = dict(tracer.scores)
    n_decided = len([a for a in engine.get_run(run.run_id).actions if a.kind != "briefing"])
    assert scores["hil_approval_rate"] == pytest.approx((n_decided - 1) / n_decided, abs=1e-4)
    assert scores["cost_usd"] == 0.0, "stub agents make no Mistral call"


def test_forecast_scores_are_posted_once_with_the_naive_comparison():
    ports = Ports(forecast="stub", agents="stub")
    bt = BacktestSummary(
        horizon_days=28, n_series=10, mase=0.8, wql=0.3, coverage_80=0.78, naive_mase=1.25
    )
    ports.forecast = lambda run_id, as_of, states: ForecastOutcome([], bt, "ok")
    engine, tracer = make(ports)
    engine.create_run(None, ["TX"])
    names = [n for n, _ in tracer.scores]
    for name in ("mase", "wql", "coverage_80", "naive_mase", "mase_vs_naive"):
        assert names.count(name) == 1, name
    assert dict(tracer.scores)["mase_vs_naive"] == pytest.approx(0.64)
