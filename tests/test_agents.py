"""lot/agents acceptance tests (docs/LOTS.md). No network, no database, no Mistral.

Seams the agents must respect so these tests can stand in for ClickHouse and Mistral:
- reads go through `hack.agents.tools.query_rows(table, **where) -> list[dict]`
  (a list/tuple value in `where` means "IN");
- writes go through `hack.db.insert_rows` (so `hack.actions.propose` and
  `hack.db.log_agent_output` work unchanged);
- Mistral is called as `hack.llm.chat(...)`, looked up at call time.
"""

import json
import os
import sys
from pathlib import Path

os.environ.setdefault("LANGFUSE_TRACING_ENABLED", "false")

import pytest

FIX = Path(__file__).parent / "fixtures" / "agents"
sys.path.insert(0, str(FIX))
from fake_llm import FakeChat

RUN = "run-fixture"
SIGNALS = json.loads((FIX / "signals.json").read_text())
SIG = {(s["store_id"], s["item_id"]): s for s in SIGNALS}


class FakeDB:
    def __init__(self, **tables):
        self.tables = {k: [dict(r) for r in v] for k, v in tables.items()}

    def insert_rows(self, table, rows):
        self.tables.setdefault(table, []).extend(dict(r) for r in rows)

    def query_rows(self, table, **where):
        def ok(row):
            return all(
                row.get(k) in v if isinstance(v, list | tuple) else row.get(k) == v
                for k, v in where.items()
            )

        return [dict(r) for r in self.tables.get(table, []) if ok(r)]

    def actions(self, kind=None, status=None):
        out = []
        for r in self.tables.get("actions", []):
            if r["run_id"] != RUN or (kind and r["kind"] != kind):
                continue
            if status and r["status"] != status:
                continue
            out.append({**r, "payload": json.loads(r["payload"])})
        return out


def _load(name):
    return json.loads((FIX / f"{name}.json").read_text())


@pytest.fixture()
def fake_db(monkeypatch):
    from hack import db
    from hack.agents import tools

    store = FakeDB(
        signals=_load("signals"), forecasts=_load("forecasts"), backtests=_load("backtests")
    )
    monkeypatch.setattr(db, "insert_rows", store.insert_rows)
    monkeypatch.setattr(tools, "query_rows", store.query_rows)
    return store


def _fake_chat(monkeypatch, script, delay=0.0):
    from hack import llm

    fake = FakeChat(script, delay=delay)
    monkeypatch.setattr(llm, "chat", fake)
    return fake


def _transfers(store):
    return {
        (a["payload"]["from_store"], a["payload"]["to_store"], a["payload"]["item_id"]): a
        for a in store.actions(kind="transfer")
    }


# --- the tools of AGENTS.md §4 exist and are traced -------------------------------------------

TOOLS = [
    "get_signals",
    "get_forecast",
    "get_backtest",
    "propose_transfer",
    "propose_order",
    "write_report",
]


@pytest.mark.parametrize("name", TOOLS)
def test_tool_exists_and_is_traced(name):
    from hack.agents import tools

    fn = getattr(tools, name)
    assert callable(fn)
    assert hasattr(fn, "__wrapped__"), f"{name} must be wrapped by hack.tracing.observe"


def test_get_signals_only_returns_own_state(fake_db):
    from hack.agents import tools

    rows = tools.get_signals(RUN, "CA", "surplus")
    assert rows and {r["state_id"] for r in rows} == {"CA"}
    assert "TX_1" not in {r["store_id"] for r in rows}


# --- state agent: in-state transfers only, never FOODS ----------------------------------------


def test_state_agent_transfers_stay_in_state_and_skip_foods(fake_db, monkeypatch):
    from hack import agents

    _fake_chat(monkeypatch, {"state_agent_CA": ["state_CA"]})
    report = agents.run_state(RUN, "CA")

    transfers = fake_db.actions(kind="transfer")
    assert transfers, "the valid HOUSEHOLD and HOBBIES transfers must be proposed"
    for a in transfers:
        p = a["payload"]
        assert p["from_store"].startswith("CA_") and p["to_store"].startswith("CA_")
        assert not p["item_id"].startswith("FOODS")
        assert a["status"] == "pending"
        assert p["proposed_by"] == "state_agent_CA"
    assert set(_transfers(fake_db)) == {
        ("CA_1", "CA_3", "HOUSEHOLD_1_118"),
        ("CA_4", "CA_2", "HOBBIES_1_001"),
    }
    assert sorted(report["transfers"]) == sorted(a["action_id"] for a in transfers)
    assert {(u["store_id"], u["item_id"]) for u in report["unmet_needs"]} >= {
        ("CA_3", "FOODS_3_090")
    }
    assert not fake_db.actions(kind="order"), "a state agent never orders"


# --- every action carries quantities that come from `signals` ---------------------------------


def test_action_fields_and_quantities_come_from_signals(fake_db, monkeypatch):
    from hack import agents

    _fake_chat(monkeypatch, {"state_agent_CA": ["state_CA"]})
    agents.run_state(RUN, "CA")

    for a in fake_db.actions(kind="transfer"):
        p = a["payload"]
        for key in ("qty_median", "qty_q90", "forecast_id", "reliability"):
            assert key in p, key
        assert p["reliability"] in {"reliable", "unreliable"}
        need = SIG[(p["to_store"], p["item_id"])]
        assert p["forecast_id"] == need["forecast_id"]

    p = _transfers(fake_db)[("CA_1", "CA_3", "HOUSEHOLD_1_118")]["payload"]
    # need 310/420 at CA_3, surplus 520/480 at CA_1; the model's 9999 is ignored
    assert (p["qty_median"], p["qty_q90"]) == (310, 420)


# --- unreliable signal: say it, propose the prudent quantity ----------------------------------


def test_unreliable_signal_is_said_and_quantity_is_prudent(fake_db, monkeypatch):
    from hack import agents

    _fake_chat(monkeypatch, {"state_agent_CA": ["state_CA"]})
    agents.run_state(RUN, "CA")

    p = _transfers(fake_db)[("CA_4", "CA_2", "HOBBIES_1_001")]["payload"]
    need, src = SIG[("CA_2", "HOBBIES_1_001")], SIG[("CA_4", "HOBBIES_1_001")]
    assert p["reliability"] == "unreliable"
    assert any(w in p["reason"].lower() for w in ("unreliable", "fiable"))
    # AGENTS.md §4.1: min(qty_median, stock − stock_sécurité)
    assert 0 < p["qty_median"] <= min(-need["gap_median"], src["on_hand"])
    assert p["qty_median"] < src["on_hand"], "safety stock must be kept at the source store"


# --- supervisor uses approved AND rejected transfers ------------------------------------------


def test_supervisor_accounts_for_approved_and_rejected_transfers(fake_db, monkeypatch):
    from hack import agents

    fake_db.tables["actions"] = _load("actions")
    chat = _fake_chat(monkeypatch, {"supervisor": ["supervisor"]})
    report = agents.run_supervisor(RUN)

    orders = {
        (a["payload"]["store_id"], a["payload"]["item_id"]): a
        for a in fake_db.actions(kind="order")
    }
    # approved transfer covers HOUSEHOLD at CA_3; rejected transfer leaves HOBBIES at CA_2 open
    assert set(orders) == {("CA_3", "FOODS_3_090"), ("CA_2", "HOBBIES_1_001")}
    foods = orders[("CA_3", "FOODS_3_090")]["payload"]
    assert (foods["qty_median"], foods["qty_q90"]) == (900, 1180)
    assert foods["forecast_id"] == SIG[("CA_3", "FOODS_3_090")]["forecast_id"]
    for a in orders.values():
        assert a["status"] == "pending" and a["payload"]["proposed_by"] == "supervisor"
    assert sorted(report["orders"]) == sorted(a["action_id"] for a in orders.values())

    prompt = json.dumps(chat.calls_for("supervisor")[0]["messages"], ensure_ascii=False)
    assert "approved" in prompt and "rejected" in prompt
    assert "autre exécution" not in prompt, "transfers of another run must not leak in"


# --- 3 states in parallel; invalid JSON replayed once -----------------------------------------


def test_three_state_agents_run_in_parallel(fake_db, monkeypatch):
    from hack import agents

    chat = _fake_chat(
        monkeypatch,
        {
            "state_agent_CA": ["state_CA"],
            "state_agent_TX": ["state_empty"],
            "state_agent_WI": ["state_empty"],
        },
        delay=0.3,
    )
    reports = agents.run_states(RUN, ["CA", "TX", "WI"])
    assert set(reports) == {"CA", "TX", "WI"}
    assert chat.max_active == 3, "state agents must call Mistral concurrently"


def test_invalid_json_is_replayed_once(fake_db, monkeypatch):
    from hack import agents

    chat = _fake_chat(monkeypatch, {"state_agent_CA": ["invalid", "state_CA"]})
    agents.run_state(RUN, "CA")
    assert len(chat.calls_for("state_agent_CA")) == 2
    assert fake_db.actions(kind="transfer")


def test_invalid_json_twice_logs_error_and_other_states_continue(fake_db, monkeypatch):
    from hack import agents

    chat = _fake_chat(
        monkeypatch,
        {
            "state_agent_CA": ["state_CA"],
            "state_agent_TX": ["invalid"],
            "state_agent_WI": ["state_empty"],
        },
    )
    reports = agents.run_states(RUN, ["CA", "TX", "WI"])

    assert len(chat.calls_for("state_agent_TX")) == 2, "one replay, not more"
    assert not [a for a in fake_db.actions() if a["payload"]["proposed_by"] == "state_agent_TX"]
    errors = [
        r
        for r in fake_db.tables.get("agent_outputs", [])
        if r["agent"] == "state_agent_TX" and "error" in r["output"].lower()
    ]
    assert errors, "the failure must be written to agent_outputs"
    assert reports["CA"]["transfers"], "CA keeps going"
    assert "WI" in reports


# --- transfer range: q90 never below the median ------------------------------------------------


def test_transfer_q90_is_capped_by_source_median_surplus_not_its_q90(monkeypatch):
    """Real case (TX, 2016-04-24): the source covers its median demand but not its q90."""
    from hack.agents import tools

    sent = {}
    monkeypatch.setattr(tools.actions, "propose", lambda **kw: sent.update(kw) or "id")
    need = {
        "store_id": "TX_2", "item_id": "HOUSEHOLD_1_110", "gap_median": -146.87,
        "gap_q90": -313.0, "reliability": "reliable", "forecast_id": "f",
    }  # fmt: skip
    source = {
        "store_id": "TX_3", "item_id": "HOUSEHOLD_1_110", "gap_median": 187.8, "gap_q90": -40.0,
        "reliability": "reliable", "demand_median": 120.0, "horizon_days": 28, "on_hand": 307.8,
    }  # fmt: skip
    tools.propose_transfer("run", need, source, "raison", "state_agent_TX")
    p = sent["payload"]
    assert (p["qty_median"], p["qty_q90"]) == (147, 188)
    assert p["qty_q90"] >= p["qty_median"]


# --- the supervisor counts what the human signed off, not what the agent proposed --------------


def test_supervisor_uses_the_quantity_the_human_signed_off(fake_db, monkeypatch):
    from hack import agents

    rows = _load("actions")
    edited = json.loads(rows[0]["payload"])  # HOUSEHOLD_1_118 CA_1 -> CA_3, proposed 310 / 420
    edited["qty_decided"] = 200  # the human cut it to 200
    rows[0] = {**rows[0], "status": "executed_sandbox", "payload": json.dumps(edited)}
    fake_db.tables["actions"] = rows
    _fake_chat(monkeypatch, {"supervisor": ["supervisor"]})
    agents.run_supervisor(RUN)

    orders = {
        (a["payload"]["store_id"], a["payload"]["item_id"]): a["payload"]
        for a in fake_db.actions(kind="order")
    }
    # need 310 / 420 at CA_3, 200 sent: 110 left at the median, 220 at q90
    household = orders[("CA_3", "HOUSEHOLD_1_118")]
    assert (household["qty_median"], household["qty_q90"]) == (110, 220)


def test_service_level_quantity_subtracts_the_signed_off_transfer(fake_db, monkeypatch):
    from hack import agents
    from hack.agents import tools

    rows = _load("actions")
    edited = json.loads(rows[0]["payload"])  # HOUSEHOLD_1_118 CA_1 -> CA_3, proposed 310 / 420
    edited["qty_decided"] = 200  # the human cut it to 200
    rows[0] = {**rows[0], "status": "executed_sandbox", "payload": json.dumps(edited)}
    fake_db.tables["actions"] = rows
    seen = {}
    monkeypatch.setattr(
        tools,
        "_service_level",
        lambda run_id, need, transferred: seen.update(
            {(need["store_id"], need["item_id"]): transferred}
        ),
    )
    _fake_chat(monkeypatch, {"supervisor": ["supervisor"]})
    agents.run_supervisor(RUN)

    assert seen[("CA_3", "HOUSEHOLD_1_118")] == 200  # not the agent's 420
