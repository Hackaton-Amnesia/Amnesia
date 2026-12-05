"""Impact et ratés du backtest : fonctions pures, sans base ni réseau."""

import os

os.environ["HACK_ENGINE"] = "mock"
os.environ["HACK_MOCK_STEP_SECONDS"] = "0"

from datetime import UTC, date, datetime

from fastapi.testclient import TestClient

from hack.api.app import app, engine
from hack.api.impact import compute_impact, misses_from_rows
from hack.api.models import Action, Alert, Run

NOW = datetime(2026, 12, 5, tzinfo=UTC)


def alert(store, item):
    return Alert(
        state_id="TX", store_id=store, cat_id=item.split("_")[0], item_id=item,
        series_id=f"{item}_{store}", days_to_stockout=5, reliability="reliable",
    )  # fmt: skip


def action(kind, item, status="pending", qty_decided=None, med=100.0, q90=150.0, **where):
    return Action(
        action_id=f"{kind}-{item}-{status}", run_id="r1", kind=kind,
        stage="state" if kind == "transfer" else "supervisor", state_id="TX", item_id=item,
        cat_id=item.split("_")[0], series_id=f"{item}_x", qty_median=med, qty_q90=q90,
        qty_decided=qty_decided, reason="test", forecast_id="f", reliability="reliable",
        proposed_by="test", status=status, **where,
    )  # fmt: skip


def run(alerts, actions):
    return Run(
        run_id="r1", as_of=date(2016, 4, 24), status="done", created_at=NOW, updated_at=NOW,
        alerts=alerts, actions=actions,
    )  # fmt: skip


def sample():
    return run(
        [alert("TX_3", "HOUSEHOLD_1_334"), alert("TX_2", "FOODS_2_360"),
         alert("TX_1", "HOBBIES_1_234"), alert("TX_3", "FOODS_3_090")],
        [
            # TX_3 / HOUSEHOLD : transfert refusé puis commande approuvée -> couverte
            action("transfer", "HOUSEHOLD_1_334", "rejected", from_store="TX_1", to_store="TX_3"),
            action("order", "HOUSEHOLD_1_334", "executed_sandbox", 150, store_id="TX_3"),
            # TX_2 / FOODS : commande en attente
            action("order", "FOODS_2_360", "pending", store_id="TX_2"),
            # TX_1 / HOBBIES : transfert refusé seulement
            action("transfer", "HOBBIES_1_234", "rejected", from_store="TX_2", to_store="TX_1"),
            # le magasin source d'un transfert n'est pas une cible
            action("transfer", "FOODS_3_090", "executed_sandbox", 80, from_store="TX_3",
                   to_store="TX_9"),
            action("briefing", "FOODS_3_090", "executed_sandbox", 9999, med=9999, q90=9999),
        ],
    )  # fmt: skip


def test_counts_follow_the_target_store_and_the_best_status():
    imp = compute_impact(sample())
    assert imp.needs_total == 4
    assert imp.needs_covered == 1
    assert imp.needs_pending == 1
    assert imp.needs_rejected == 1
    assert imp.needs_uncovered == 1  # TX_3 / FOODS_3_090 : seule la source est TX_3
    total = imp.needs_covered + imp.needs_pending + imp.needs_rejected + imp.needs_uncovered
    assert total == imp.needs_total


def test_briefing_is_ignored_in_units():
    imp = compute_impact(sample())
    assert imp.units_secured == 150 + 80
    assert imp.units_at_stake_median == 5 * 100
    assert imp.units_at_stake_q90 == 5 * 150


def test_capped_transfer_counts_the_median_at_stake():
    r = run(
        [alert("TX_3", "HOBBIES_1_001")],
        [action("transfer", "HOBBIES_1_001", "executed_sandbox", 40, med=60, q90=40,
                from_store="TX_1", to_store="TX_3")],
    )  # fmt: skip
    imp = compute_impact(r)
    assert imp.units_at_stake_median == 60
    assert imp.units_at_stake_q90 == 60  # max(q90, médiane) quand le transfert est plafonné
    assert imp.units_secured == 40 and imp.needs_covered == 1


def test_approved_with_zero_units_does_not_cover():
    r = run(
        [alert("TX_1", "HOBBIES_1_354")],
        [action("transfer", "HOBBIES_1_354", "executed_sandbox", 0, med=4, q90=0,
                from_store="TX_2", to_store="TX_1")],
    )  # fmt: skip
    imp = compute_impact(r)
    assert imp.needs_covered == 0 and imp.needs_uncovered == 1
    assert imp.units_at_stake_q90 == 4


def test_no_price_means_no_dollar_figure():
    imp = compute_impact(sample())
    assert imp.revenue_protected_usd is None and imp.prices_known is False
    assert "$" not in imp.summary
    assert imp.summary.startswith("1 rupture sur 4 couverte par une action approuvée")

    failing = compute_impact(sample(), lambda run_id, pairs: None)
    assert failing.revenue_protected_usd is None and failing.prices_known is False

    partial = compute_impact(sample(), lambda run_id, pairs: {("TX_3", "HOUSEHOLD_1_334"): 2.0})
    assert partial.revenue_protected_usd is None and partial.prices_known is False


def test_prices_value_the_secured_units():
    seen = []

    def prices(run_id, pairs):
        seen.append((run_id, pairs))
        return {("TX_3", "HOUSEHOLD_1_334"): 2.5, ("TX_9", "FOODS_3_090"): 10.0}

    imp = compute_impact(sample(), prices)
    assert seen == [("r1", [("TX_3", "HOUSEHOLD_1_334"), ("TX_9", "FOODS_3_090")])]
    assert imp.prices_known is True
    assert imp.revenue_protected_usd == 150 * 2.5 + 80 * 10.0
    assert "$ de ventes protégées" in imp.summary


def test_misses_compare_each_series_with_the_naive_baseline():
    rows = [
        ("A", 0.8, 1.0),
        ("B", 1.4, 1.0),  # pire de 0.4
        ("C", 2.0, 1.1),  # pire de 0.9
        ("D", 1.0, 1.0),  # égal : pas un raté
        ("E", float("nan"), 1.0),  # non comparable
        ("F", 1.2, None),  # pas de ligne naïve
    ]
    m = misses_from_rows(rows)
    assert m.n_worse_than_naive == 2
    assert m.share_worse_than_naive == 0.5  # 2 sur 4 séries comparables
    assert [w.series_id for w in m.worst] == ["C", "B"]
    assert m.worst[0].mase == 2.0 and m.worst[0].naive_mase == 1.1
    assert len(misses_from_rows([(str(i), 2.0, 1.0) for i in range(9)]).worst) == 5
    assert misses_from_rows([]).share_worse_than_naive is None


def test_mock_demo_run_carries_an_impact():
    engine.cache_clear()
    body = TestClient(app).get("/runs/demo").json()
    imp = body["impact"]
    assert imp["needs_total"] == len(body["alerts"]) > 0
    assert imp["needs_covered"] == imp["needs_total"]  # tout est approuvé ou repris en commande
    assert imp["units_secured"] > 0
    assert imp["revenue_protected_usd"] is None and imp["prices_known"] is False
    assert body["backtest"]["misses"] is None  # le factice n'invente pas de ratés
