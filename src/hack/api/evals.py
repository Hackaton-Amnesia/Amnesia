"""Rule-based evaluation of the actions the agents propose (0 $, deterministic).

Business rules (docs/BRIQUES.md §2): a transfer stays inside one state and never moves FOODS;
every quantity cites a real forecast_id; the median never exceeds q90. Each violation becomes a
Langfuse score, so the policy is checked and scored on every run, not only written down.

In stub mode every action carries forecast_id "stub": compliance is 0 on purpose, the tag
`agents:stub` explains why. No make-up.
"""

from typing import Any

from hack.api.models import Action, Run


def _state_of(store_id: str | None) -> str:
    return (store_id or "").split("_")[0]


def check_action(action: Action) -> list[str]:
    """Violation codes of one action, empty when it complies."""
    if action.kind == "briefing":  # a note to the human: no quantity, nothing to check
        return []
    bad: list[str] = []
    if action.kind == "transfer":
        if _state_of(action.from_store) != _state_of(action.to_store):
            bad.append("R1_cross_state")
        if action.cat_id == "FOODS":
            bad.append("R1_food_transfer")
    if not action.forecast_id or action.forecast_id == "stub":
        bad.append("R5_no_forecast_id")
    if action.qty_median > action.qty_q90:
        bad.append("Q_bounds")
    return bad


def evaluate(tracer: Any, run: Run, stage: str) -> float | None:
    """Score the actions of one stage on the run's trace.

    Posts `policy_compliance` (share of actions without violation) and one categorical
    `policy_violation` per faulty action. Returns the compliance, None when nothing to check.
    """
    actions = [a for a in run.actions if a.stage == stage and a.kind != "briefing"]
    if not actions:
        return None
    ok = 0
    for action in actions:
        codes = check_action(action)
        if not codes:
            ok += 1
            continue
        detail = f"{action.action_id} {action.kind} {action.item_id} : {', '.join(codes)}"
        tracer.score(run, "policy_violation", codes[0], detail)
    compliance = round(ok / len(actions), 4)
    tracer.score(
        run, "policy_compliance", compliance, f"{stage} : {ok}/{len(actions)} actions conformes"
    )
    return compliance
