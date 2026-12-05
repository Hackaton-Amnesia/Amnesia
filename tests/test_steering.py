"""Steering: standing instructions (issue #5) and run notes reach the model through hack.llm.chat."""

import os

os.environ["HACK_ENGINE"] = "mock"
os.environ["HACK_MOCK_STEP_SECONDS"] = "0"

import pytest
from fastapi.testclient import TestClient

from hack.api import views
from hack.api.app import app, engine
from hack.harness import steering


@pytest.fixture(autouse=True)
def clean():
    steering.reset()
    yield
    steering.reset()


def test_standing_instructions_go_into_the_system_prompt_once_with_their_version():
    steering.put_instructions("state_agent_TX", "Garde 2 semaines de stock à TX_2", "Maria")
    messages = [
        {"role": "system", "content": "Tu es l'agent du Texas."},
        {"role": "user", "content": "u"},
    ]
    added = steering.apply(messages, agent="state_agent_TX", run_id="r1")
    steering.apply(messages, agent="state_agent_TX", run_id="r1")  # a retry: not added twice
    assert messages[0]["content"].count("Garde 2 semaines") == 1
    assert added == {"instructions_version": 1}
    other = [{"role": "system", "content": "s"}]
    assert steering.apply(other, agent="supervisor", run_id="r1") == {}


def test_a_run_note_is_read_once_by_its_agent_and_bridges_a_tool_message():
    steering.push("r1", "supervisor", "commande au plus juste", "Lucas")
    messages = [{"role": "system", "content": "s"}, {"role": "tool", "content": "{}"}]
    assert steering.apply(messages, agent="state_agent_TX", run_id="r1") == {}  # another agent
    added = steering.apply(messages, agent="supervisor", run_id="r1")
    assert [m["role"] for m in messages[-2:]] == ["assistant", "user"]
    assert "commande au plus juste" in messages[-1]["content"]
    assert added["notes"][0]["by"] == "Lucas"
    assert steering.apply(messages, agent="supervisor", run_id="r1") == {}  # delivered once


def test_hack_llm_chat_hands_the_instructions_to_mistral(monkeypatch):
    from hack import llm

    sent = {}

    class Resp:
        model = "m"
        usage = type("U", (), {"prompt_tokens": 1, "completion_tokens": 1})()
        choices = [
            type("C", (), {"message": type("M", (), {"content": "{}", "tool_calls": None})()})()
        ]

    class Client:
        class chat:  # noqa: N801
            @staticmethod
            def complete(**kw):
                sent.update(kw)
                return Resp()

    monkeypatch.setattr(llm, "client", lambda: Client())
    monkeypatch.setattr(llm.db, "log_agent_output", lambda **kw: None)
    steering.put_instructions("state_agent_CA", "pas de transfert depuis CA_4", "Io")
    llm.chat([{"role": "system", "content": "s"}], agent="state_agent_CA", run_id="r9")
    assert "pas de transfert depuis CA_4" in sent["messages"][0]["content"]


def test_instructions_routes_follow_the_issue_5_contract():
    engine.cache_clear()
    client = TestClient(app)
    empty = client.get("/agents/supervisor/instructions").json()
    assert (empty["version"], empty["text"]) == (0, "")
    saved = client.put(
        "/agents/supervisor/instructions", json={"text": "budget serré", "by": "Maria"}
    )
    assert saved.status_code == 200
    assert {k: saved.json()[k] for k in ("agent", "text", "by", "version")} == {
        "agent": "supervisor", "text": "budget serré", "by": "Maria", "version": 1,
    }  # fmt: skip
    assert (
        client.put("/agents/supervisor/instructions", json={"text": "x", "by": "M"}).json()[
            "version"
        ]
        == 2
    )
    assert client.get("/agents/nobody/instructions").status_code == 404
    assert (
        client.put("/agents/supervisor/instructions", json={"text": "x", "by": ""}).status_code
        == 422
    )


def test_trace_node_route_answers_for_timeline_nodes_and_404_otherwise():
    engine.cache_clear()
    client = TestClient(app)
    root = client.get("/runs/demo/trace/root")
    assert root.status_code == 200 and root.json()["source"] == "timeline"
    node = client.get("/runs/demo/trace-graph").json()["nodes"][1]
    assert client.get(f"/runs/demo/trace/{node['id']}").json()["name"] == node["name"]
    assert client.get("/runs/demo/trace/nope").status_code == 404


def test_observation_detail_parses_json_cuts_long_output_and_refuses_another_run():
    run = engine().get_run("demo")
    run.trace_id = "trace-demo"
    o = {
        "id": "g", "traceId": "trace-demo", "type": "GENERATION", "name": "mistral.chat",
        "input": '[{"role": "user", "content": "Propose."}]', "output": "x" * 30_000,
    }  # fmt: skip
    detail = views.observation_detail(run, o)
    assert detail["input"] == [{"role": "user", "content": "Propose."}]
    assert detail["output"].endswith("[coupé]") and len(detail["output"]) < 21_000
    with pytest.raises(LookupError):
        views.observation_detail(run, {**o, "traceId": "another-run"})
