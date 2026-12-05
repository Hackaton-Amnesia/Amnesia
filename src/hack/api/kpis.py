"""Stock and demand per store, department and item: what the run itself does not carry.

Three sources, same interface:
- SignalsKpis   : the `signals` table written by the forecast pipeline (stock + Timestral demand)
- HqKpis        : the per-store databases (`store_*`, `hq`), when they exist
- InventoryKpis : the simulated `hackathon.inventory` (stock known, demand unknown)
- MockKpis      : invented figures for the mock engine
- NoKpis        : nothing known

Each row says what is known with `stock_known` / `demand_known`: an unknown figure is 0 with
its flag at False, never a made-up number.
"""

import random
import zlib
from datetime import date
from functools import lru_cache

DEPTS = ["FOODS_1", "FOODS_2", "FOODS_3", "HOBBIES_1", "HOBBIES_2", "HOUSEHOLD_1", "HOUSEHOLD_2"]
DEPT_OF_ITEM = "arrayStringConcat(arraySlice(splitByChar('_', item_id), 1, 2), '_')"
WORST = (
    "multiIf(countIf(reliability = 'unreliable') > 0, 'unreliable', "
    "countIf(reliability = 'watch') > 0, 'watch', 'reliable')"
)


def dept_of(item_id: str) -> str:
    return "_".join(item_id.split("_")[:2])


class NoKpis:
    def stores(self, run_id: str, as_of: date) -> dict[str, dict]:
        return {}

    def depts(self, run_id: str, as_of: date, store_id: str) -> list[dict]:
        return []

    def items(self, run_id: str, as_of: date, store_id: str, dept_id: str) -> list[dict]:
        return []

    def prepare(self, as_of: date) -> None:
        pass


class MockKpis(NoKpis):
    """Invented but stable figures: the same store always shows the same numbers."""

    def _row(self, key: str, scale: float) -> dict:
        rng = random.Random(zlib.crc32(key.encode()))
        demand = round(rng.uniform(0.6, 1.4) * scale)
        on_hand = round(demand * rng.uniform(0.5, 1.8))
        q90 = round(demand * 1.25)
        return {
            "on_hand": on_hand, "demand_median": demand, "demand_q90": q90,
            "gap_median": on_hand - demand, "gap_q90": on_hand - q90,
            "stock_known": True, "demand_known": True,
        }  # fmt: skip

    def stores(self, run_id: str, as_of: date) -> dict[str, dict]:
        from hack.api.mock import STORES

        return {s: self._row(s, 40_000) for stores in STORES.values() for s in stores}

    def depts(self, run_id: str, as_of: date, store_id: str) -> list[dict]:
        return [{"dept_id": d, **self._row(f"{store_id}/{d}", 6_000)} for d in DEPTS]

    def items(self, run_id: str, as_of: date, store_id: str, dept_id: str) -> list[dict]:
        rows = []
        for i in range(1, 9):
            item = f"{dept_id}_{i * 37:03d}"
            row = self._row(f"{store_id}/{item}", 300)
            kind = (
                "need"
                if row["gap_q90"] < 0
                else ("surplus" if row["gap_median"] > row["demand_median"] * 0.5 else "ok")
            )
            rows.append({"item_id": item, "kind": kind, "reliability": "reliable", **row})
        return rows


class InventoryKpis(NoKpis):
    """Real simulated stock from the `inventory` table. Demand is unknown without the pipeline."""

    def prepare(self, as_of: date) -> None:
        """Make sure the simulated stock exists for this date (lot data builds it on demand)."""
        from hack import data, db

        n = (
            db.client()
            .query(
                f"SELECT count() FROM {db.T}.inventory FINAL WHERE as_of = {{a:Date}}",
                parameters={"a": as_of},
            )
            .result_rows[0][0]
        )
        if not n:
            data.build_inventory(as_of)

    @staticmethod
    @lru_cache(maxsize=64)
    def _query(sql: str, as_of: date, store_id: str = "", dept_id: str = "") -> tuple:
        from hack import db

        res = db.client().query(
            sql.replace("{T}", db.T), parameters={"a": as_of, "s": store_id, "d": dept_id + "_"}
        )
        return tuple(dict(zip(res.column_names, r, strict=True)) for r in res.result_rows)

    @staticmethod
    def _stock_only(row: dict) -> dict:
        return {
            **row, "demand_median": 0, "demand_q90": 0, "gap_median": 0, "gap_q90": 0,
            "stock_known": True, "demand_known": False,
        }  # fmt: skip

    def stores(self, run_id: str, as_of: date) -> dict[str, dict]:
        rows = self._query(
            "SELECT store_id, sum(on_hand) AS on_hand FROM {T}.inventory FINAL "
            "WHERE as_of = {a:Date} GROUP BY store_id",
            as_of,
        )
        return {r["store_id"]: self._stock_only({"on_hand": r["on_hand"]}) for r in rows}

    def depts(self, run_id: str, as_of: date, store_id: str) -> list[dict]:
        rows = self._query(
            f"SELECT {DEPT_OF_ITEM} AS dept_id, sum(on_hand) AS on_hand FROM {{T}}.inventory FINAL "
            "WHERE as_of = {a:Date} AND store_id = {s:String} GROUP BY dept_id ORDER BY dept_id",
            as_of,
            store_id,
        )
        return [self._stock_only(dict(r)) for r in rows]

    def items(self, run_id: str, as_of: date, store_id: str, dept_id: str) -> list[dict]:
        rows = self._query(
            "SELECT item_id, on_hand FROM {T}.inventory FINAL WHERE as_of = {a:Date} "
            "AND store_id = {s:String} AND startsWith(item_id, {d:String}) "
            "ORDER BY on_hand DESC LIMIT 200",
            as_of,
            store_id,
            dept_id,
        )
        return [self._stock_only({**r, "kind": "ok", "reliability": "watch"}) for r in rows]


class HqKpis(InventoryKpis):
    """Stock from the per-store databases (`store_ca_1` ... `store_wi_3`, national views in `hq`).

    Simulated day by day by scripts/stores (reorder points, supplier lead times, disruptions).
    Each row also carries `on_order` (units on the way). Demand is unknown without the pipeline.
    """

    STORES = ("CA_1", "CA_2", "CA_3", "CA_4", "TX_1", "TX_2", "TX_3", "WI_1", "WI_2", "WI_3")

    def prepare(self, as_of: date) -> None:
        pass  # the store databases already hold every day

    @staticmethod
    def available() -> bool:
        from hack import db

        try:
            n = (
                db.client()
                .query(
                    "SELECT count() FROM system.tables WHERE database = 'hq' AND name = 'v_inventory'"
                )
                .result_rows[0][0]
            )
        except Exception:  # noqa: BLE001 - no database yet means "not available"
            return False
        return bool(n)

    def _store_db(self, store_id: str) -> str:
        if store_id not in self.STORES:  # the name goes into SQL: only known stores
            raise LookupError(f"unknown store: {store_id}")
        return f"store_{store_id.lower()}"

    def stores(self, run_id: str, as_of: date) -> dict[str, dict]:
        rows = self._query(
            "SELECT store_id, sum(on_hand) AS on_hand, sum(on_order) AS on_order "
            "FROM hq.v_inventory WHERE date = {a:Date} GROUP BY store_id",
            as_of,
        )
        return {
            r["store_id"]: self._stock_only({k: v for k, v in r.items() if k != "store_id"})
            for r in rows
        }

    def depts(self, run_id: str, as_of: date, store_id: str) -> list[dict]:
        rows = self._query(
            f"SELECT {DEPT_OF_ITEM} AS dept_id, sum(on_hand) AS on_hand, sum(on_order) AS on_order, "
            f"countIf(stockout = 1) AS n_stockout FROM {self._store_db(store_id)}.inventory "
            "WHERE date = {a:Date} GROUP BY dept_id ORDER BY dept_id",
            as_of,
        )
        return [self._stock_only(dict(r)) for r in rows]

    def items(self, run_id: str, as_of: date, store_id: str, dept_id: str) -> list[dict]:
        rows = self._query(
            f"SELECT item_id, on_hand, on_order, stockout FROM {self._store_db(store_id)}.inventory "
            "WHERE date = {a:Date} AND startsWith(item_id, {d:String}) ORDER BY on_hand LIMIT 300",
            as_of,
            "",
            dept_id,
        )
        return [self._stock_only({**r, "kind": "ok", "reliability": "watch"}) for r in rows]


class SignalsKpis(InventoryKpis):
    """Stock and Timestral demand from the pipeline's `signals` rows (AGENTS.md section 5.2)."""

    AGG = (
        "sum(on_hand) AS on_hand, sum(demand_median) AS demand_median, sum(demand_q90) AS demand_q90, "
        "sum(gap_median) AS gap_median, sum(gap_q90) AS gap_q90"
    )

    def _signals(self, sql: str, run_id: str, store_id: str = "", dept_id: str = "") -> list[dict]:
        from hack import db

        res = db.client().query(
            sql.replace("{T}", db.T), parameters={"r": run_id, "s": store_id, "d": dept_id + "_"}
        )
        known = {"stock_known": True, "demand_known": True}
        return [{**dict(zip(res.column_names, r, strict=True)), **known} for r in res.result_rows]

    def stores(self, run_id: str, as_of: date) -> dict[str, dict]:
        rows = self._signals(
            f"SELECT store_id, {self.AGG} FROM {{T}}.signals "
            "WHERE run_id = {r:String} AND horizon_days <= 28 GROUP BY store_id",
            run_id,
        )
        return {r.pop("store_id"): r for r in rows}

    def depts(self, run_id: str, as_of: date, store_id: str) -> list[dict]:
        return self._signals(
            f"SELECT {DEPT_OF_ITEM} AS dept_id, {self.AGG}, min(days_to_stockout) AS days_to_stockout, "
            f"countIf(kind = 'need') AS n_items_at_risk, {WORST} AS reliability FROM {{T}}.signals "
            "WHERE run_id = {r:String} AND horizon_days <= 28 AND store_id = {s:String} "
            "GROUP BY dept_id ORDER BY dept_id",
            run_id,
            store_id,
        )

    def items(self, run_id: str, as_of: date, store_id: str, dept_id: str) -> list[dict]:
        return self._signals(
            "SELECT item_id, series_id, on_hand, demand_median, demand_q90, gap_median, gap_q90, "
            "days_to_stockout, reliability, kind FROM {T}.signals WHERE run_id = {r:String} "
            "AND horizon_days <= 28 AND store_id = {s:String} AND startsWith(item_id, {d:String}) "
            "ORDER BY gap_q90 LIMIT 300",
            run_id,
            store_id,
            dept_id,
        )
