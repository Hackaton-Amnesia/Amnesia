"""Source du stock lue par la chaîne de prévision : `HACK_STOCK_SOURCE` (inventory | hq).

Aucune base : le client ClickHouse est remplacé par un faux qui rend des lignes fixes.
"""

import importlib
import logging
from datetime import date
from types import SimpleNamespace

import pytest

# `hack.forecast.run` est aussi la fonction exportée par le paquet : on prend le module par son nom.
run_mod = importlib.import_module("hack.forecast.run")

AS_OF = date(2016, 4, 24)
INVENTORY_ROWS = [("TX_1", "HOUSEHOLD_1_118", 40.0), ("TX_2", "FOODS_3_090", 12.0)]
HQ_ROWS = [("TX_1", "HOUSEHOLD_1_118", 3), ("TX_2", "FOODS_3_090", 7)]


class FakeClient:
    """Rend `hq_rows` pour `hq.v_inventory`, `inventory_rows` sinon. Garde les requêtes."""

    def __init__(self, hq_rows=None, inventory_rows=None, hq_error: Exception | None = None):
        self.hq_rows = HQ_ROWS if hq_rows is None else hq_rows
        self.inventory_rows = INVENTORY_ROWS if inventory_rows is None else inventory_rows
        self.hq_error = hq_error
        self.queries: list[tuple[str, dict]] = []

    def query(self, sql: str, parameters: dict | None = None):
        self.queries.append((sql, parameters or {}))
        if "hq.v_inventory" in sql:
            if self.hq_error is not None:
                raise self.hq_error
            return SimpleNamespace(result_rows=self.hq_rows)
        return SimpleNamespace(result_rows=self.inventory_rows)

    def tables(self) -> list[str]:
        return ["hq" if "hq.v_inventory" in sql else "inventory" for sql, _ in self.queries]


@pytest.fixture
def fake(monkeypatch):
    client = FakeClient()
    monkeypatch.setattr(run_mod.db, "client", lambda: client)
    monkeypatch.delenv("HACK_STOCK_SOURCE", raising=False)
    return client


def _as_dict(rows) -> dict[tuple[str, str], float]:
    return {(store, item): float(on_hand) for store, item, on_hand in rows}


def test_default_reads_inventory_only(fake):
    stock = run_mod._inventory(AS_OF)

    assert stock == _as_dict(INVENTORY_ROWS)
    assert fake.tables() == ["inventory"]
    sql, params = fake.queries[0]
    assert "inventory FINAL" in sql and "source = 'synthetic'" in sql
    assert params == {"as_of": AS_OF}


@pytest.mark.parametrize("value", ["inventory", " Inventory ", ""])
def test_explicit_inventory_reads_inventory_only(fake, monkeypatch, value):
    monkeypatch.setenv("HACK_STOCK_SOURCE", value)

    assert run_mod._inventory(AS_OF) == _as_dict(INVENTORY_ROWS)
    assert fake.tables() == ["inventory"]


def test_hq_reads_store_databases(fake, monkeypatch, caplog):
    monkeypatch.setenv("HACK_STOCK_SOURCE", "hq")

    with caplog.at_level(logging.WARNING, logger="hack.forecast"):
        stock = run_mod._inventory(AS_OF)

    assert stock == _as_dict(HQ_ROWS)
    assert all(isinstance(v, float) for v in stock.values())
    assert fake.tables() == ["hq"]
    sql, params = fake.queries[0]
    assert "date = {as_of:Date}" in sql
    assert params == {"as_of": AS_OF}
    assert not caplog.records


def test_hq_without_database_falls_back_with_warning(fake, monkeypatch, caplog):
    fake.hq_error = RuntimeError("Database hq does not exist")
    monkeypatch.setenv("HACK_STOCK_SOURCE", "hq")

    with caplog.at_level(logging.WARNING, logger="hack.forecast"):
        stock = run_mod._inventory(AS_OF)

    assert stock == _as_dict(INVENTORY_ROWS)
    assert fake.tables() == ["hq", "inventory"]
    assert [r.levelname for r in caplog.records] == ["WARNING"]
    assert "illisible" in caplog.records[0].getMessage()


def test_hq_without_the_date_falls_back_with_warning(fake, monkeypatch, caplog):
    fake.hq_rows = []
    monkeypatch.setenv("HACK_STOCK_SOURCE", "hq")

    with caplog.at_level(logging.WARNING, logger="hack.forecast"):
        stock = run_mod._inventory(AS_OF)

    assert stock == _as_dict(INVENTORY_ROWS)
    assert fake.tables() == ["hq", "inventory"]
    assert [r.levelname for r in caplog.records] == ["WARNING"]
    assert str(AS_OF) in caplog.records[0].getMessage()


def test_unknown_value_reads_inventory_with_warning(fake, monkeypatch, caplog):
    monkeypatch.setenv("HACK_STOCK_SOURCE", "entrepot")

    with caplog.at_level(logging.WARNING, logger="hack.forecast"):
        stock = run_mod._inventory(AS_OF)

    assert stock == _as_dict(INVENTORY_ROWS)
    assert fake.tables() == ["inventory"]
    assert any("inconnu" in r.getMessage() for r in caplog.records)
