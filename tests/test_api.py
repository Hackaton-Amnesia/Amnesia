"""API contract tests on the mock engine: no network, no database."""

import os

os.environ["HACK_ENGINE"] = "mock"
os.environ["HACK_MOCK_STEP_SECONDS"] = "0"

import pytest
from fastapi.testclient import TestClient

from hack.api.app import app, engine


@pytest.fixture()
def client() -> TestClient:
    engine.cache_clear()
    return TestClient(app)


def _decide_all(
    client: TestClient, run: dict, stage: str, decision: str = "approve", **extra
) -> None:
    for action in run["actions"]:
        if action["stage"] == stage and action["status"] == "pending":
            r = client.post(
                f"/actions/{action['action_id']}/decision",
                json={"decision": decision, "by": "test", **extra},
            )
            assert r.status_code == 200, r.text


def test_health(client):
    assert client.get("/health").json() == {
        "ok": True,
        "engine": "mock",
        "stages": None,
        "stock_source": "MockKpis",
    }


def test_latest_is_a_finished_run_from_the_start(client):
    run = client.get("/runs/latest").json()
    assert run["status"] == "done"
    assert run["backtest"]["mase"] < run["backtest"]["naive_mase"]
    assert run["stock_source"] == "synthetic"
    assert {s["step"] for s in run["timeline"]} >= {
        "forecast",
        "state_approval",
        "supervisor",
        "supervisor_approval",
    }


def test_run_stops_at_both_human_checkpoints(client):
    run_id = client.post("/runs", json={"as_of": "2016-04-24"}).json()["run_id"]
    run = client.get(f"/runs/{run_id}").json()
    assert run["status"] == "awaiting_state_approval"
    assert run["supervisor"] is None, "the supervisor must not run before the transfers are decided"
    assert all(a["kind"] == "transfer" for a in run["actions"])

    _decide_all(client, run, "state")
    run = client.get(f"/runs/{run_id}").json()
    assert run["status"] == "awaiting_supervisor_approval"
    assert all(a["status"] == "pending" for a in run["actions"] if a["kind"] == "order")

    _decide_all(client, run, "supervisor")
    assert client.get(f"/runs/{run_id}").json()["status"] == "done"


def test_business_rules_hold(client):
    run_id = client.post("/runs").json()["run_id"]
    run = client.get(f"/runs/{run_id}").json()
    for a in run["actions"]:
        assert a["cat_id"] != "FOODS", "food is never transferred (cold chain)"
        assert a["from_store"][:2] == a["to_store"][:2] == a["state_id"], (
            "transfers stay inside a state"
        )
        assert a["qty_median"] <= a["qty_q90"] and a["forecast_id"]


def test_refused_transfer_becomes_an_order(client):
    run_id = client.post("/runs", json={"states": ["TX"]}).json()["run_id"]
    run = client.get(f"/runs/{run_id}").json()
    refused = run["actions"][0]
    client.post(
        f"/actions/{refused['action_id']}/decision", json={"decision": "reject", "by": "Maria"}
    )
    _decide_all(client, client.get(f"/runs/{run_id}").json(), "state")
    run = client.get(f"/runs/{run_id}").json()
    orders = [a for a in run["actions"] if a["kind"] == "order"]
    assert any(
        o["item_id"] == refused["item_id"] and o["store_id"] == refused["to_store"] for o in orders
    )
    assert {a["state_id"] for a in run["actions"]} == {"TX"}


def test_edit_needs_a_quantity_and_a_decision_is_final(client):
    run_id = client.post("/runs").json()["run_id"]
    action = client.get(f"/runs/{run_id}").json()["actions"][0]
    url = f"/actions/{action['action_id']}/decision"
    assert client.post(url, json={"decision": "edit", "by": "Maria"}).status_code == 409
    assert client.post(url, json={"decision": "approve", "by": ""}).status_code == 422
    edited = client.post(url, json={"decision": "edit", "by": "Maria", "qty": 350}).json()
    assert (edited["status"], edited["qty_decided"], edited["decided_by"]) == (
        "executed_sandbox",
        350,
        "Maria",
    )
    assert client.post(url, json={"decision": "reject", "by": "Maria"}).status_code == 409


def test_forecast_shape(client):
    daily = client.get("/runs/demo/forecast", params={"series_id": "FOODS_3_090_CA_3"}).json()
    assert (
        daily["step"] == "day"
        and len(daily["forecast"]["ts"]) == 28
        and len(daily["backtest"]["actual"]) == 28
    )
    assert all(
        lo <= m <= hi
        for lo, m, hi in zip(
            daily["forecast"]["q10"],
            daily["forecast"]["median"],
            daily["forecast"]["q90"],
            strict=True,
        )
    )
    assert daily["history"]["ts"][-1] == "2016-04-24" and daily["forecast"]["ts"][0] == "2016-04-25"
    weekly = client.get(
        "/runs/demo/forecast", params={"series_id": "FOODS_3_090_CA_3", "horizon": 91}
    ).json()
    assert weekly["step"] == "week" and len(weekly["forecast"]["ts"]) == 13
    assert (
        client.get("/runs/demo/forecast", params={"series_id": "x", "horizon": 5}).status_code
        == 422
    )


def test_unknown_ids_are_404(client):
    assert client.get("/runs/nope").status_code == 404
    assert (
        client.post("/actions/nope/decision", json={"decision": "approve", "by": "x"}).status_code
        == 404
    )


def test_weekly_forecast_comes_with_weekly_history(client):
    weekly = client.get(
        "/runs/demo/forecast", params={"series_id": "FOODS_3_090_CA_3", "horizon": 91}
    ).json()
    hist, median = weekly["history"]["value"], weekly["forecast"]["median"]
    assert len(hist) == 17 and weekly["history"]["ts"][-1] == "2016-04-24"
    assert 0.5 < (sum(median) / len(median)) / (sum(hist) / len(hist)) < 2, (
        "same scale on both sides"
    )
