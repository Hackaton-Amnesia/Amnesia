"""Build the "faussement réel" per-store ClickHouse layout from M5 (LOCAL ClickHouse only).

One database per store (store_ca_1 ... store_wi_3, identical schema) + head office `hq`.
Sales are the M5 truth; inventory / purchase orders / receipts are SIMULATED with a
vectorised (s,S) policy (loop over days, numpy across all items of a store).

Idempotent: DROP + CREATE the 11 databases. Never touches `hackathon.*` (read only).
Run: uv run python scripts/stores/build_store_dbs.py
"""

from __future__ import annotations

import time
from datetime import date, timedelta

import numpy as np
import pyarrow as pa

from hack import db

SEED = 20160424
START = date(2011, 1, 29)
STORES = ["CA_1", "CA_2", "CA_3", "CA_4", "TX_1", "TX_2", "TX_3", "WI_1", "WI_2", "WI_3"]
SRC = "hackathon"

# Lead time range (days, inclusive) by category: FOODS short, HOUSEHOLD/HOBBIES longer.
LEAD_TIME = {"FOODS": (2, 3), "HOBBIES": (4, 6), "HOUSEHOLD": (5, 7)}
Z_SERVICE = 1.65  # ~95% cycle service level
INIT_COVER_DAYS = 14

# Supplier disruptions: (name, stores, cat, order window start, end, mode, params)
#   mode "hold": orders placed in the window arrive no earlier than params[0] + U(0, params[1]) days
#   mode "extra": orders placed in the window get U(params[0], params[1]) extra days of delay
DISRUPTIONS = [
    (
        "TX HOUSEHOLD supplier strike",
        {"TX_1", "TX_3"},
        "HOUSEHOLD",
        date(2016, 4, 14),
        date(2016, 5, 6),
        "hold",
        (date(2016, 5, 10), 4),
    ),
    (
        "TX_2 HOUSEHOLD partial (carrier backlog)",
        {"TX_2"},
        "HOUSEHOLD",
        date(2016, 4, 11),
        date(2016, 4, 22),
        "extra",
        (5, 8),
    ),
    (
        "Wisconsin winter storm",
        {"WI_1", "WI_2", "WI_3"},
        None,
        date(2014, 1, 3),
        date(2014, 1, 12),
        "extra",
        (3, 6),
    ),
    (
        "CA FOODS Thanksgiving trucking crunch",
        {"CA_1", "CA_2", "CA_3", "CA_4"},
        "FOODS",
        date(2013, 11, 18),
        date(2013, 11, 30),
        "extra",
        (2, 4),
    ),
    (
        "West-coast port congestion (HOBBIES)",
        {"CA_3", "CA_4"},
        "HOBBIES",
        date(2015, 2, 2),
        date(2015, 2, 27),
        "extra",
        (8, 12),
    ),
]

STORE_META = {  # all values fictitious (simulation)
    "CA_1": ("Fresno", date(2004, 3, 15), 9800, "Avery Fictio"),
    "CA_2": ("Sacramento", date(2006, 9, 1), 8700, "Blair Simulé"),
    "CA_3": ("San Jose", date(2002, 5, 20), 12400, "Casey Placeholder"),
    "CA_4": ("Bakersfield", date(2009, 11, 2), 6100, "Devon Exemplar"),
    "TX_1": ("Waco", date(2005, 2, 7), 9100, "Emery Mockwell"),
    "TX_2": ("San Antonio", date(2003, 8, 18), 11200, "Finley Notreal"),
    "TX_3": ("Austin", date(2008, 4, 28), 10300, "Gray Synthetica"),
    "WI_1": ("Madison", date(2007, 6, 11), 8300, "Harper Demoson"),
    "WI_2": ("Green Bay", date(2010, 10, 4), 9600, "Indy Fakerson"),
    "WI_3": ("Eau Claire", date(2004, 1, 26), 7700, "Jules Sampleton"),
}

SUPPLIERS = [  # fictitious
    ("SUP-F01", "Prairie Pantry Distribution (fictitious)", "FOODS", 2),
    ("SUP-F02", "Golden Valley Fresh Co. (fictitious)", "FOODS", 3),
    ("SUP-F03", "Lone Oak Grocers Supply (fictitious)", "FOODS", 2),
    ("SUP-H01", "Brightline Home Goods (fictitious)", "HOUSEHOLD", 6),
    ("SUP-H02", "Cedar & Pine Household (fictitious)", "HOUSEHOLD", 7),
    ("SUP-H03", "Tri-State Cleanware (fictitious)", "HOUSEHOLD", 5),
    ("SUP-B01", "Kite & Compass Toys (fictitious)", "HOBBIES", 5),
    ("SUP-B02", "Maple Craft Wholesale (fictitious)", "HOBBIES", 6),
]


def ch():
    return db.client()


def cmd(sql: str) -> None:
    ch().command(sql)


def dbname(store: str) -> str:
    return "store_" + store.lower()


# --------------------------------------------------------------------------- schema
STORE_DDL = [
    """CREATE TABLE {d}.catalog (
        item_id LowCardinality(String), dept_id LowCardinality(String), cat_id LowCardinality(String),
        lead_time_days UInt8, reorder_point UInt32, order_up_to UInt32, shelf_capacity UInt32
    ) ENGINE = MergeTree ORDER BY item_id""",
    """CREATE TABLE {d}.sales (
        date Date, item_id LowCardinality(String), units UInt32,
        unit_price Decimal(10, 2), revenue Decimal(12, 2)
    ) ENGINE = MergeTree PARTITION BY toYear(date) ORDER BY (item_id, date)""",
    """CREATE TABLE {d}.inventory (
        date Date, item_id LowCardinality(String), on_hand UInt32, on_order UInt32, stockout UInt8
    ) ENGINE = MergeTree PARTITION BY toYear(date) ORDER BY (item_id, date)""",
    """CREATE TABLE {d}.receipts (
        date Date, item_id LowCardinality(String), qty UInt32,
        source Enum8('supplier' = 1, 'transfer' = 2), po_id String, delay_days Int8
    ) ENGINE = MergeTree ORDER BY (item_id, date)""",
    """CREATE TABLE {d}.purchase_orders (
        po_id String, order_date Date, item_id LowCardinality(String), qty UInt32,
        expected_date Date, received_date Nullable(Date), supplier_id LowCardinality(String)
    ) ENGINE = MergeTree ORDER BY (item_id, order_date)""",
    """CREATE TABLE {d}.transfers (
        transfer_id String, date Date, item_id LowCardinality(String), qty UInt32,
        direction Enum8('in' = 1, 'out' = 2), counterpart_store LowCardinality(String),
        status LowCardinality(String)
    ) ENGINE = MergeTree ORDER BY (date, item_id)""",
]


def guard_target() -> None:
    """DROP DATABASE on a shared cluster is destructive: require an explicit opt-in off localhost."""
    import os

    host = os.getenv("CH_HOST", "localhost")
    if host not in ("localhost", "127.0.0.1") and os.getenv("STORES_ALLOW_REMOTE") != "1":
        raise SystemExit(
            f"Refusing to DROP/CREATE store_* and hq on {host}. "
            "Re-run with STORES_ALLOW_REMOTE=1 once the team agreed (this recreates 11 databases)."
        )
    print(f"target ClickHouse: {host}")


def create_databases() -> None:
    guard_target()
    for s in STORES:
        d = dbname(s)
        cmd(f"DROP DATABASE IF EXISTS {d} SYNC")
        cmd(
            f"CREATE DATABASE {d} COMMENT 'SIMULATED store POS/WMS for {s} (M5-derived, faussement reel)'"
        )
        for ddl in STORE_DDL:
            cmd(ddl.format(d=d))
    cmd("DROP DATABASE IF EXISTS hq SYNC")
    cmd("CREATE DATABASE hq COMMENT 'SIMULATED head office (fictitious reference data)'")


def build_hq_reference() -> None:
    cmd("""CREATE TABLE hq.stores (
        store_id LowCardinality(String), state_id LowCardinality(String), db_name String, city String,
        opened Date, surface_m2 UInt32, manager String
    ) ENGINE = MergeTree ORDER BY store_id COMMENT 'Fictitious values - simulation'""")
    rows = [[s, s[:2], dbname(s), *STORE_META[s]] for s in STORES]
    ch().insert(
        "hq.stores",
        rows,
        column_names=["store_id", "state_id", "db_name", "city", "opened", "surface_m2", "manager"],
    )

    cmd(f"""CREATE TABLE hq.items ENGINE = MergeTree ORDER BY item_id AS
        SELECT DISTINCT item_id, dept_id, cat_id FROM {SRC}.m5_sales""")
    cmd(
        f"CREATE TABLE hq.calendar ENGINE = MergeTree ORDER BY date AS SELECT * FROM {SRC}.m5_calendar"
    )
    cmd("""CREATE TABLE hq.suppliers (
        supplier_id String, name String, cat_id LowCardinality(String), typical_lead_time_days UInt8
    ) ENGINE = MergeTree ORDER BY supplier_id COMMENT 'Fictitious suppliers'""")
    ch().insert(
        "hq.suppliers",
        [list(r) for r in SUPPLIERS],
        column_names=["supplier_id", "name", "cat_id", "typical_lead_time_days"],
    )
    # Agent write target: same column layout as hackathon.actions.
    cmd("CREATE TABLE hq.actions AS hackathon.actions")


def build_hq_views() -> None:
    for t in ["sales", "inventory", "receipts", "catalog", "purchase_orders", "transfers"]:
        cmd(f"CREATE TABLE hq.all_{t} ENGINE = Merge(REGEXP('^store_'), '^{t}$')")
        cmd(f"""CREATE VIEW hq.v_{t} AS
            SELECT upper(replaceOne(_database, 'store_', '')) AS store_id, * FROM hq.all_{t}""")


# --------------------------------------------------------------------------- simulation
def disruption_delay(
    store: str, cats: np.ndarray, t: int, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """(extra delay days, hold days) for POs placed on day index t (cats = category per PO)."""
    extra = np.zeros(len(cats), dtype=np.int64)
    hold = np.zeros(len(cats), dtype=np.int64)  # min days from order date to arrival (0 = none)
    d = START + timedelta(days=t)
    for _name, stores, cat, d0, d1, mode, p in DISRUPTIONS:
        if store not in stores or not (d0 <= d <= d1):
            continue
        m = np.ones(len(cats), bool) if cat is None else (cats == cat)
        if not m.any():
            continue
        if mode == "extra":
            extra[m] += rng.integers(p[0], p[1] + 1, m.sum())
        else:  # hold until a date: return as "arrival not before"
            hold[m] = np.maximum(hold[m], (p[0] - d).days + rng.integers(0, p[1] + 1, m.sum()))
    return extra, hold


def simulate_store(store: str, rng: np.random.Generator) -> dict:
    c = ch()
    items = c.query(
        f"SELECT DISTINCT item_id, dept_id, cat_id FROM {SRC}.m5_sales WHERE store_id = {{s:String}} "
        "ORDER BY item_id",
        parameters={"s": store},
    ).result_rows
    item_ids = np.array([r[0] for r in items])
    cats = np.array([r[2] for r in items])
    n = len(items)
    sales = c.query_np(
        f"SELECT sales FROM {SRC}.m5_sales WHERE store_id = {{s:String}} ORDER BY item_id, date",
        parameters={"s": store},
    )
    sales = np.asarray(sales).reshape(-1).astype(np.float32)
    T = len(sales) // n
    assert T * n == len(sales), "m5_sales must be dense item x day"
    S = sales.reshape(n, T).T.copy()  # (T, n)

    # Launch day = first day with a sale; demand stats over active period
    launch = np.argmax(S > 0, axis=0)
    never = S.max(axis=0) == 0
    launch[never] = T
    active = np.arange(T)[:, None] >= launch[None, :]
    cnt = np.maximum(active.sum(axis=0), 1)
    mu = (S * active).sum(axis=0) / cnt
    var = ((S - mu) ** 2 * active).sum(axis=0) / cnt
    sd = np.sqrt(var)

    lo = np.array([LEAD_TIME[k][0] for k in cats])
    hi = np.array([LEAD_TIME[k][1] for k in cats])
    lt = rng.integers(lo, hi + 1).astype(np.int32)
    rop = np.ceil(mu * lt + Z_SERVICE * sd * np.sqrt(lt)).astype(np.int64)
    rop = np.maximum(rop, 1)
    cover = rng.uniform(10, 14, n)
    out = np.maximum(np.ceil(rop + cover * mu).astype(np.int64), rop + 2)
    shelf = np.ceil(out * rng.uniform(1.15, 1.4, n)).astype(np.int64) + 2
    supplier_by_cat = {k: [s[0] for s in SUPPLIERS if s[2] == k] for k in LEAD_TIME}
    supplier = np.array(
        [supplier_by_cat[k][i % len(supplier_by_cat[k])] for i, k in enumerate(cats)]
    )

    on_hand = np.zeros(n, np.int64)
    on_order = np.zeros(n, np.int64)
    pipe = np.zeros((T + 80, n), np.int64)  # qty arriving on day t
    OH = np.zeros((T, n), np.uint32)
    OO = np.zeros((T, n), np.uint32)
    SO = np.zeros((T, n), np.uint8)
    po_item, po_t, po_qty, po_exp, po_arr, po_delay = [], [], [], [], [], []
    Si = S.astype(np.int64)

    for t in range(T):
        start_now = launch == t
        if start_now.any():
            on_hand[start_now] = np.minimum(
                np.round(INIT_COVER_DAYS * mu[start_now]), shelf[start_now]
            )
        arr = pipe[t]
        on_hand += arr
        on_order -= arr
        dem = Si[t]
        act = launch <= t
        sold = np.minimum(dem, on_hand)
        on_hand -= sold
        # stockout = out of stock at end of day (demand not fully served or shelf empty)
        so = act & ((dem > sold) | (on_hand == 0))
        pos = on_hand + on_order
        trig = act & (pos <= rop)
        if trig.any():
            idx = np.nonzero(trig)[0]
            qty = out[idx] - pos[idx]
            base = np.where(rng.random(len(idx)) < 0.07, rng.integers(2, 7, len(idx)), 0)
            base += (rng.random(len(idx)) < 0.10).astype(np.int64)  # 1-day slips
            ext, hold = disruption_delay(store, cats[idx], t, rng)
            delay = np.maximum(base + ext, hold - lt[idx])
            arr_t = t + lt[idx] + delay
            np.add.at(pipe, (arr_t, idx), qty)
            on_order[idx] += qty
            po_item.append(idx)
            po_t.append(np.full(len(idx), t))
            po_qty.append(qty)
            po_exp.append(t + lt[idx])
            po_arr.append(arr_t)
            po_delay.append(delay)
        OH[t] = on_hand
        OO[t] = on_order
        SO[t] = so

    po = {
        k: np.concatenate(v)
        for k, v in {
            "item": po_item,
            "t": po_t,
            "qty": po_qty,
            "exp": po_exp,
            "arr": po_arr,
            "delay": po_delay,
        }.items()
    }
    return {
        "item_ids": item_ids,
        "items": items,
        "cats": cats,
        "T": T,
        "active": active,
        "OH": OH,
        "OO": OO,
        "SO": SO,
        "lt": lt,
        "rop": rop,
        "out": out,
        "shelf": shelf,
        "supplier": supplier,
        "po": po,
    }


def insert_arrow(table: str, cols: dict, chunk: int = 2_000_000) -> None:
    n = len(next(iter(cols.values())))
    for i in range(0, n, chunk):
        ch().insert_arrow(table, pa.table({k: v[i : i + chunk] for k, v in cols.items()}))


def days_to_date32(t: np.ndarray) -> pa.Array:
    base = (START - date(1970, 1, 1)).days
    return pa.array((t + base).astype(np.int32), type=pa.date32())


def load_store(store: str, r: dict) -> None:
    d = dbname(store)
    ch().insert(
        f"{d}.catalog",
        [
            [
                it[0],
                it[1],
                it[2],
                int(r["lt"][i]),
                int(r["rop"][i]),
                int(r["out"][i]),
                int(r["shelf"][i]),
            ]
            for i, it in enumerate(r["items"])
        ],
        column_names=[
            "item_id",
            "dept_id",
            "cat_id",
            "lead_time_days",
            "reorder_point",
            "order_up_to",
            "shelf_capacity",
        ],
    )
    # Sales: M5 truth, units > 0 only (POS lines), price via wm_yr_wk; computed server-side.
    cmd(f"""INSERT INTO {d}.sales
        SELECT s.date, s.item_id, s.sales,
               toDecimal64(coalesce(p.sell_price, 0), 2),
               toDecimal64(s.sales * toDecimal64(coalesce(p.sell_price, 0), 2), 2)
        FROM (SELECT date, item_id, sales FROM {SRC}.m5_sales WHERE store_id = '{store}' AND sales > 0) AS s
        INNER JOIN {SRC}.m5_calendar AS c ON c.date = s.date
        LEFT JOIN (SELECT item_id, wm_yr_wk, sell_price FROM {SRC}.m5_prices WHERE store_id = '{store}') AS p
               ON p.item_id = s.item_id AND p.wm_yr_wk = c.wm_yr_wk
        SETTINGS join_use_nulls = 1""")

    tt, ii = np.nonzero(r["active"])  # inventory rows only once the item is listed
    names = r["item_ids"]
    insert_arrow(
        f"{d}.inventory",
        {
            "date": days_to_date32(tt),
            "item_id": pa.DictionaryArray.from_arrays(
                pa.array(ii.astype(np.int32)), pa.array(names)
            ),
            "on_hand": pa.array(r["OH"][tt, ii]),
            "on_order": pa.array(r["OO"][tt, ii]),
            "stockout": pa.array(r["SO"][tt, ii]),
        },
    )

    po = r["po"]
    T = r["T"]
    seq = np.arange(len(po["t"]))
    po_ids = np.char.add(f"PO-{store}-", np.char.zfill(seq.astype(str), 7))
    received = po["arr"] < T
    item_arr = pa.DictionaryArray.from_arrays(
        pa.array(po["item"].astype(np.int32)), pa.array(names)
    )
    rec_date = days_to_date32(po["arr"])
    insert_arrow(
        f"{d}.purchase_orders",
        {
            "po_id": pa.array(po_ids),
            "order_date": days_to_date32(po["t"]),
            "item_id": item_arr,
            "qty": pa.array(po["qty"].astype(np.uint32)),
            "expected_date": days_to_date32(po["exp"]),
            "received_date": pa.array(
                rec_date.to_numpy(zero_copy_only=False), type=pa.date32(), mask=~received
            ),
            "supplier_id": pa.array(r["supplier"][po["item"]]),
        },
    )
    m = received
    insert_arrow(
        f"{d}.receipts",
        {
            "date": days_to_date32(po["arr"][m]),
            "item_id": pa.DictionaryArray.from_arrays(
                pa.array(po["item"][m].astype(np.int32)), pa.array(names)
            ),
            "qty": pa.array(po["qty"][m].astype(np.uint32)),
            "source": pa.array(["supplier"] * int(m.sum())),
            "po_id": pa.array(po_ids[m]),
            "delay_days": pa.array(np.minimum(po["delay"][m], 127).astype(np.int8)),
        },
    )


def main() -> None:
    t0 = time.time()
    rng = np.random.default_rng(SEED)
    create_databases()
    build_hq_reference()
    for s in STORES:
        t1 = time.time()
        r = simulate_store(s, rng)
        load_store(s, r)
        so_rate = r["SO"][r["active"]].mean()
        print(
            f"{s}: items={len(r['items'])} POs={len(r['po']['t'])} stockout_rate={so_rate:.3%} "
            f"({time.time() - t1:.0f}s)",
            flush=True,
        )
        del r
    build_hq_views()
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
