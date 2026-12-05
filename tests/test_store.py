"""ClickHouseStore against a real ClickHouse, in the test database. Skipped when unreachable."""

import pytest

from hack.api.models import Run
from hack.config import ROOT, settings

PAYLOAD = {
    "item_id": "HOUSEHOLD_1_334", "from_store": "TX_1", "to_store": "TX_3", "qty_median": 240,
    "qty_q90": 330, "forecast_id": "f1", "reliability": "reliable", "proposed_by": "state_agent_TX",
}  # fmt: skip


@pytest.fixture(scope="module")
def store():
    from hack import db
    from hack.api.store import ClickHouseStore

    assert settings.ch_database != "hackathon", "tests never touch the real database"
    s = ClickHouseStore()
    try:
        db.client().command("SELECT 1")
    except Exception as err:  # noqa: BLE001
        pytest.skip(f"ClickHouse unreachable: {err}")
    c = db.client()
    c.command(f"CREATE DATABASE IF NOT EXISTS {db.T}")
    sql = (ROOT / "sql" / "schema.sql").read_text().replace("hackathon.", f"{db.T}.")
    lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
    for stmt in "\n".join(lines).split(";"):
        if stmt.strip() and "CREATE DATABASE" not in stmt:
            c.command(stmt)
    s.init()
    yield s
    c.command(f"DROP DATABASE IF EXISTS {db.T}")


def test_action_lifecycle_in_clickhouse(store):
    a = store.propose(run_id="r1", kind="transfer", payload=PAYLOAD, rationale="besoin")
    b = store.propose(run_id="r1", kind="transfer", payload=PAYLOAD, rationale="besoin")
    assert [x.status for x in store.list_actions("r1")] == ["pending", "pending"]
    got = store.get_action(a)
    assert (got.stage, got.state_id, got.series_id, got.qty_q90) == (
        "state",
        "TX",
        "HOUSEHOLD_1_334_TX_3",
        330,
    )

    edited = store.decide(a, decision="edit", by="Maria", qty=200)
    assert (edited.status, edited.qty_decided, edited.decided_by) == (
        "executed_sandbox",
        200,
        "Maria",
    )
    assert store.decide(b, decision="reject", by="Maria", qty=None).status == "rejected"
    after = {x.action_id: x for x in store.list_actions("r1")}
    assert (after[a].status, after[a].decision, after[a].qty_decided) == (
        "executed_sandbox",
        "edit",
        200,
    )
    assert (after[b].status, after[b].decided_by) == ("rejected", "Maria")
    with pytest.raises(ValueError, match="already decided"):
        store.decide(a, decision="approve", by="x", qty=None)
    for missing in ("nope", "00000000-0000-0000-0000-000000000000"):
        with pytest.raises(KeyError):
            store.get_action(missing)


def test_runs_are_saved_and_the_latest_version_wins(store):
    run = Run(run_id="r1", as_of="2016-04-24", status="forecasting", created_at="2026-12-05T12:00:00Z",
              updated_at="2026-12-05T12:00:00Z", trace_id="t1")  # fmt: skip
    store.save_run(run)
    run.status = "done"
    store.save_run(run)
    loaded = [r for r in store.load_runs() if r.run_id == "r1"]
    assert len(loaded) == 1 and loaded[0].status == "done" and loaded[0].trace_id == "t1"


def test_usage_by_agent_reads_agent_outputs(store):
    from hack import db

    for tokens in (100, 50):
        db.log_agent_output(run_id="r1", agent="supervisor", model="mistral-large-4", input="i",
                            output="o", input_tokens=tokens, output_tokens=10)  # fmt: skip
    assert store.usage_by_agent("r1") == {
        "supervisor": {"tokens_in": 150, "tokens_out": 20, "model": "mistral-large-4", "calls": 2}
    }


def test_three_threads_can_query_at_once(store):
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(3) as pool:
        ids = list(
            pool.map(
                lambda i: store.propose(
                    run_id="r2", kind="order", payload=PAYLOAD, rationale=str(i)
                ),
                range(9),
            )
        )
    assert len(set(ids)) == 9 and len(store.list_actions("r2")) == 9
