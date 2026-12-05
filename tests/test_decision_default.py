"""What a plain approval signs (`qty_decided`), in memory: no database, no network."""

from hack.api.store import MemoryStore

ORDER = {
    "kind": "order", "item_id": "FOODS_3_090", "store_id": "TX_2", "qty_median": 983,
    "qty_q90": 1784, "forecast_id": "f", "reliability": "watch", "proposed_by": "supervisor",
}  # fmt: skip
TRANSFER = {
    "kind": "transfer", "item_id": "HOUSEHOLD_1_110", "from_store": "TX_3", "to_store": "TX_2",
    "qty_median": 147, "qty_q90": 188, "forecast_id": "f", "reliability": "reliable",
    "proposed_by": "state_agent_TX",
}  # fmt: skip


def _approve(payload: dict, kind: str, decision: str = "approve", qty=None) -> float | None:
    store = MemoryStore()
    action_id = store.propose(run_id="r", kind=kind, payload=payload, rationale="")
    return store.decide(action_id, decision=decision, by="test", qty=qty).qty_decided


def test_order_with_service_level_signs_the_service_level_quantity():
    # Real case (run 906dfb40): food at 98 % -> 3 298, not the q90 of 1 784.
    payload = {**ORDER, "service_level": 0.98, "qty_service_level": 3298}
    assert _approve(payload, "order") == 3298


def test_order_without_service_level_signs_the_q90():
    assert _approve(ORDER, "order") == 1784


def test_transfer_still_signs_its_q90():
    assert _approve({**TRANSFER, "qty_service_level": 999}, "transfer") == 188


def test_an_edit_always_wins():
    payload = {**ORDER, "service_level": 0.98, "qty_service_level": 3298}
    assert _approve(payload, "order", decision="edit", qty=1200) == 1200
