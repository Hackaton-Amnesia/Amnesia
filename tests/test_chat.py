"""Orchestrator chat, offline: mock engine and a scripted fake model. No network."""

import os

os.environ["HACK_ENGINE"] = "mock"
os.environ["HACK_MOCK_STEP_SECONDS"] = "0"
os.environ["LANGFUSE_TRACING_ENABLED"] = "false"

import json

import pytest
from fastapi.testclient import TestClient

from hack.api import chat
from hack.api.app import app, engine
from hack.harness import LLMReply, ToolCall


class FakeLLM:
    def __init__(self, *replies):
        self.replies, self.seen = list(replies), []

    def __call__(self, messages, tools):
        self.seen.append(([dict(m) for m in messages], tools))
        return self.replies.pop(0)


def call(name, **args):
    return LLMReply(
        "", [ToolCall(f"id_{name}", name, json.dumps(args))], 200, 20, "mistral-small-latest"
    )


def say(text):
    return LLMReply(text, [], 300, 40, "mistral-small-latest")


@pytest.fixture()
def eng():
    engine.cache_clear()
    return engine()


def test_orchestrator_reads_tools_then_answers(eng):
    llm = FakeLLM(
        call("run_overview"),
        call("list_actions", status="rejected"),
        say("Un transfert a été refusé."),
    )
    reply = chat.answer(
        eng, "demo", chat.ChatIn(message="Qu'est-ce qui a été refusé ?", by="Maria"), llm=llm
    )
    assert reply.reply == "Un transfert a été refusé."
    assert [(s.tool, s.ok) for s in reply.steps] == [("run_overview", True), ("list_actions", True)]
    assert (reply.tokens_in, reply.tokens_out, reply.model) == (700, 80, "mistral-small-latest")
    assert reply.cost_usd is not None and reply.cost_usd > 0
    # the tool results went back to the model as real data
    overview = json.loads(llm.seen[1][0][-1]["content"])
    assert overview["status"] == "done" and overview["mock"] is True and overview["n_alerts"] > 0
    rejected = json.loads(llm.seen[2][0][-1]["content"])
    assert rejected and all(a["status"] == "rejected" for a in rejected)
    # the question, who asks and the run reach the model
    first_user = llm.seen[0][0][1]["content"]
    assert "demo" in first_user and "Maria" in first_user and "refusé" in first_user


def test_the_orchestrator_has_no_tool_that_decides(eng):
    names = {t.name for t in chat.build_tools(eng, "demo")}
    assert names == {
        "run_overview", "list_alerts", "list_actions", "agent_calls",
        "stores_overview", "store_departments", "department_items", "forecast_summary",
    }  # fmt: skip
    assert not any(
        word in n for n in names for word in ("decide", "approve", "reject", "propose", "edit")
    )


def test_every_tool_returns_data_on_a_real_run_shape(eng):
    tools = {t.name: t for t in chat.build_tools(eng, "demo")}
    assert tools["run_overview"].call("{}")["actions_by_kind_and_status"]
    assert tools["list_alerts"].call('{"state": "TX", "limit": 3}')[0]["state_id"] == "TX"
    assert [c["agent"] for c in tools["agent_calls"].call("{}")][-1] == "supervisor"
    stores = tools["stores_overview"].call('{"state": "TX"}')
    assert [s["store_id"] for s in stores] == ["TX_1", "TX_2", "TX_3"] and "stock_known" in stores[
        0
    ]
    assert len(tools["store_departments"].call('{"store_id": "TX_3"}')["depts"]) == 7
    assert tools["department_items"].call('{"store_id": "TX_3", "dept_id": "FOODS_3", "limit": 4}')
    summary = tools["forecast_summary"].call('{"series_id": "FOODS_3_090_TX_3"}')
    assert (
        summary["next_28_days"]["q10"]
        <= summary["next_28_days"]["median"]
        <= summary["next_28_days"]["q90"]
    )
    with pytest.raises(ValueError, match="magasin inconnu"):
        tools["store_departments"].call('{"store_id": "ZZ_9"}')


def test_approved_means_a_human_said_yes(eng):
    """A model asks for "approved": it must get the actions a human approved (executed_sandbox)."""
    tools = {t.name: t for t in chat.build_tools(eng, "demo")}
    yes = [
        a
        for a in tools["list_actions"].call("{}")
        if a["status"] in ("approved", "executed_sandbox")
    ]
    assert any(a["status"] == "executed_sandbox" for a in yes)
    assert tools["list_actions"].call('{"status": "approved"}') == yes
    assert tools["list_actions"].call('{"status": "executed_sandbox"}') == yes
    pending = tools["list_actions"].call('{"status": "pending"}')
    assert all(a["status"] == "pending" for a in pending)
    # totals are computed in code: the model must not add up quantities itself
    totals = tools["run_overview"].call("{}")["totals"]
    for kind in ("transfer", "order"):
        mine = [a for a in yes if a["kind"] == kind]
        assert totals[kind]["approved"]["count"] == len(mine)
        assert totals[kind]["approved"]["units"] == sum(a["qty_decided"] for a in mine)


def test_history_is_passed_and_bounded(eng):
    history = [
        chat.ChatTurn(role="user" if i % 2 == 0 else "assistant", content=f"tour {i}")
        for i in range(20)
    ]
    llm = FakeLLM(say("ok"))
    chat.answer(eng, "demo", chat.ChatIn(message="Et maintenant ?", history=history), llm=llm)
    user = llm.seen[0][0][1]["content"]
    assert "tour 19" in user and "tour 12" in user and "tour 11" not in user


def test_route_validates_and_reports_errors():
    engine.cache_clear()
    client = TestClient(app)
    assert client.post("/runs/nope/chat", json={"message": "bonjour"}).status_code == 404
    assert client.post("/runs/demo/chat", json={"message": ""}).status_code == 422
