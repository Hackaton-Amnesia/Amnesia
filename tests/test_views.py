"""The six view routes (docs/api-graphe.md), on the mock engine and on pure functions."""

import os

os.environ["HACK_ENGINE"] = "mock"
os.environ["HACK_MOCK_STEP_SECONDS"] = "0"

import pytest
from fastapi.testclient import TestClient

from hack.api import views
from hack.api.app import app, engine
from hack.api.kpis import NoKpis


@pytest.fixture()
def client() -> TestClient:
    engine.cache_clear()
    return TestClient(app)


def test_flow_graph_has_hubs_stores_supplier_and_one_edge_per_action(client):
    run = client.get("/runs/demo").json()
    graph = client.get("/runs/demo/graph").json()
    kinds = [n["type"] for n in graph["nodes"]]
    assert (kinds.count("state_hub"), kinds.count("store"), kinds.count("supplier")) == (3, 10, 1)
    assert {e["action_id"] for e in graph["edges"]} == {a["action_id"] for a in run["actions"]}
    ids = {n["id"] for n in graph["nodes"]}
    for e in graph["edges"]:
        assert e["source"] in ids and e["target"] in ids
        assert (e["source"] == "supplier") == (e["kind"] == "order")
        assert e["dept_id"] == "_".join(e["item_id"].split("_")[:2])
    tx3 = next(n for n in graph["nodes"] if n["id"] == "TX_3")
    assert (
        tx3["status"] == "need"
        and tx3["kpis"]["n_alerts"] > 0
        and tx3["kpis"]["stock_known"] is True
    )
    hub = next(n for n in graph["nodes"] if n["id"] == "hub_TX")
    stores = [n for n in graph["nodes"] if n.get("store_id", "").startswith("TX_")]
    assert hub["kpis"]["on_hand"] == sum(n["kpis"]["on_hand"] for n in stores)


def test_flow_graph_filters(client):
    tx = client.get("/runs/demo/graph", params={"state": "TX"}).json()
    assert {n["state_id"] for n in tx["nodes"] if n["type"] != "supplier"} == {"TX"}
    assert all(e["target"].startswith("TX_") for e in tx["edges"])
    foods = client.get("/runs/demo/graph", params={"dept_id": "FOODS_3"}).json()
    assert foods["edges"] and {e["dept_id"] for e in foods["edges"]} == {"FOODS_3"}
    assert client.get("/runs/demo/graph", params={"state": "ZZ"}).status_code == 422


def test_store_summary_and_dept_items(client):
    store = client.get("/runs/demo/stores/TX_3").json()
    assert store["state_id"] == "TX" and len(store["depts"]) == 7
    assert store["incoming"] and all(e["target"] == "TX_3" for e in store["incoming"])
    one = client.get("/runs/demo/stores/TX_3", params={"dept_id": "FOODS_3"}).json()
    assert [d["dept_id"] for d in one["depts"]] == ["FOODS_3"] and one["depts"][0][
        "n_items_at_risk"
    ] >= 1
    items = client.get("/runs/demo/stores/TX_3/depts/FOODS_3").json()["items"]
    flagged = next(i for i in items if i["item_id"] == "FOODS_3_090")
    assert flagged["kind"] == "need" and flagged["series_id"] == "FOODS_3_090_TX_3"
    assert client.get(f"/runs/demo/forecast?series_id={flagged['series_id']}").status_code == 200
    assert client.get("/runs/demo/stores/ZZ_9").status_code == 404
    assert client.get("/runs/nope/stores/TX_3").status_code == 404


def test_agents_and_rerun(client):
    calls = client.get("/runs/demo/agents").json()
    assert [c["agent"] for c in calls] == [
        "forecast_pipeline", "state_agent_CA", "state_agent_TX", "state_agent_WI", "supervisor"
    ]  # fmt: skip
    assert all(c["status"] == "done" for c in calls) and calls[-1]["model"] == "mistral-large-4"
    small = client.post(
        "/runs/demo/agents/supervisor/rerun", json={"model": "mistral-small-latest"}
    ).json()
    assert (
        small["model"] == "mistral-small-latest" and 0 < small["cost_usd"] < calls[-1]["cost_usd"]
    )
    assert client.post("/runs/demo/agents/nobody/rerun", json={"model": "x"}).status_code == 404


def test_trace_graph_is_a_single_tree(client):
    graph = client.get("/runs/demo/trace-graph").json()
    ids = {n["id"] for n in graph["nodes"]}
    roots = [n for n in graph["nodes"] if n["parent_id"] is None]
    assert len(roots) == 1 and all(n["parent_id"] in ids for n in graph["nodes"] if n["parent_id"])
    assert graph["source"] == "timeline"


def test_unknown_stock_is_flagged_not_invented(client):
    run = engine().get_run("demo")
    graph = views.flow_graph(run, NoKpis())
    assert all(
        n["kpis"]["stock_known"] is False and n["kpis"]["on_hand"] == 0 for n in graph["nodes"]
    )
    dept = views.store_summary(run, NoKpis(), "TX_3", "FOODS_3")["depts"][0]
    assert (
        dept["stock_known"] is False
        and dept["demand_known"] is False
        and dept["days_to_stockout"] is not None
    )


def test_langfuse_observations_become_a_tree_with_agents_and_costs(client):
    run = engine().get_run("demo")
    obs = [
        {"id": "a", "type": "AGENT", "name": "state_agent_TX", "startTime": "2026-12-05T12:00:00.000Z",
         "endTime": "2026-12-05T12:00:05.000Z"},
        {"id": "g", "type": "GENERATION", "name": "mistral.chat", "parentObservationId": "a",
         "startTime": "2026-12-05T12:00:01.000Z", "endTime": "2026-12-05T12:00:03.500Z",
         "usageDetails": {"input": 1000, "output": 100}, "providedModelName": "mistral-large-4"},
        {"id": "t", "type": "TOOL", "name": "tool.get_signals", "parentObservationId": "a",
         "startTime": "2026-12-05T12:00:03.600Z", "endTime": "2026-12-05T12:00:03.900Z", "level": "ERROR"},
    ]  # fmt: skip
    graph = views.langfuse_trace(run, obs)
    by_id = {n["id"]: n for n in graph["nodes"]}
    assert graph["source"] == "langfuse" and by_id["a"]["parent_id"] == "root"
    assert (by_id["g"]["type"], by_id["g"]["agent"], by_id["g"]["latency_ms"]) == (
        "generation",
        "state_agent_TX",
        2500,
    )
    assert by_id["g"]["cost_usd"] == pytest.approx((1000 * 1.36 + 100 * 4.18) / 1e6, abs=1e-6)
    assert (by_id["t"]["type"], by_id["t"]["status"]) == ("tool", "error")
    assert by_id["t"]["langfuse_url"].endswith("?observation=t")
