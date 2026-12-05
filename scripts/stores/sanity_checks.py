"""Sanity checks for the per-store layout (LOCAL ClickHouse).

Run: uv run python scripts/stores/sanity_checks.py
"""

from __future__ import annotations

from hack import db

STORES = ["ca_1", "ca_2", "ca_3", "ca_4", "tx_1", "tx_2", "tx_3", "wi_1", "wi_2", "wi_3"]
AS_OF = "2016-04-24"


def show(title: str, sql: str, limit: int = 60) -> list:
    r = db.client().query(sql)
    print(f"\n## {title}")
    print(" | ".join(r.column_names))
    for row in r.result_rows[:limit]:
        print(" | ".join(str(v) for v in row))
    if len(r.result_rows) > limit:
        print(f"... ({len(r.result_rows)} rows)")
    return r.result_rows


ROWCOUNTS = " UNION ALL ".join(
    f"""SELECT '{s}' AS store,
        (SELECT count() FROM store_{s}.catalog) AS catalog,
        (SELECT count() FROM store_{s}.sales) AS sales,
        (SELECT count() FROM store_{s}.inventory) AS inventory,
        (SELECT count() FROM store_{s}.purchase_orders) AS purchase_orders,
        (SELECT count() FROM store_{s}.receipts) AS receipts,
        (SELECT count() FROM store_{s}.transfers) AS transfers"""
    for s in STORES
)
ROWCOUNTS = f"SELECT * FROM ({ROWCOUNTS}) ORDER BY store"

TOTALS = """SELECT (SELECT sum(units) FROM hq.v_sales) AS v_sales_units,
                   (SELECT sum(sales) FROM hackathon.m5_sales) AS m5_units,
                   v_sales_units = m5_units AS exact_match,
                   (SELECT round(sum(revenue)) FROM hq.v_sales) AS v_sales_revenue_usd,
                   (SELECT countIf(unit_price = 0) FROM hq.v_sales) AS lines_without_price"""

# on_hand_t = on_hand_{t-1} - min(units_t, on_hand_{t-1} + receipts_t) + receipts_t
IDENTITY = """
WITH d AS (
  SELECT store_id, item_id, date, i.on_hand,
         lagInFrame(toInt64(i.on_hand), 1, -1) OVER w AS prev,
         lagInFrame(date, 1) OVER w AS prev_date,
         coalesce(s.units, 0) AS units, coalesce(r.qty, 0) AS rec
  FROM hq.v_inventory i
  LEFT JOIN (SELECT store_id, item_id, date, sum(units) units FROM hq.v_sales GROUP BY ALL) s
         USING (store_id, item_id, date)
  LEFT JOIN (SELECT store_id, item_id, date, sum(qty) qty FROM hq.v_receipts GROUP BY ALL) r
         USING (store_id, item_id, date)
  WHERE cityHash64(store_id, item_id) % 100 = 7          -- ~1% sample of item-stores
  WINDOW w AS (PARTITION BY store_id, item_id ORDER BY date ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
)
SELECT count() AS checked_item_days, uniqExact(store_id, item_id) AS item_stores,
       countIf(on_hand != prev - least(units, prev + rec) + rec) AS violations
FROM d WHERE prev >= 0 AND prev_date = date - 1
SETTINGS join_use_nulls = 1"""

STOCKOUT_BY_CAT = """
SELECT c.cat_id, round(100 * avg(i.stockout), 2) AS pct_item_days_stockout,
       round(100 * avg(i.stockout AND s.units > 0), 2) AS pct_with_unserved_demand_flag
FROM hq.v_inventory i
JOIN hq.v_catalog c USING (store_id, item_id)
LEFT JOIN hq.v_sales s USING (store_id, item_id, date)
GROUP BY c.cat_id ORDER BY c.cat_id"""

STOCKOUT_BY_STATE_HH_2016 = """
SELECT store_id, toStartOfWeek(date) AS week, round(100 * avg(stockout), 1) AS pct_stockout_household
FROM hq.v_inventory i JOIN hq.v_catalog c USING (store_id, item_id)
WHERE c.cat_id = 'HOUSEHOLD' AND store_id LIKE 'TX%' AND date BETWEEN '2016-03-27' AND '2016-05-22'
GROUP BY ALL ORDER BY store_id, week"""

# Demo alert: as of AS_OF, project cover = (on_hand + inbound POs due within 14d) / avg daily sales (28d).
# Overdue POs (expected before AS_OF, not received by AS_OF) are NOT counted (supplier has no ETA).
ALERT = f"""
WITH toDate('{AS_OF}') AS as_of,
inv AS (SELECT store_id, item_id, on_hand FROM hq.v_inventory WHERE date = as_of),
dem AS (SELECT store_id, item_id, sum(units) / 28 AS avg_daily
        FROM hq.v_sales WHERE date BETWEEN as_of - 27 AND as_of GROUP BY ALL),
inbound AS (SELECT store_id, item_id, sum(qty) AS inbound_14d
            FROM hq.v_purchase_orders
            WHERE order_date <= as_of AND expected_date BETWEEN as_of + 1 AND as_of + 14
              AND (received_date IS NULL OR received_date > as_of) GROUP BY ALL),
overdue AS (SELECT store_id, item_id, count() AS overdue_pos, sum(qty) AS overdue_qty
            FROM hq.v_purchase_orders
            WHERE expected_date <= as_of AND (received_date IS NULL OR received_date > as_of) GROUP BY ALL),
truth AS (SELECT store_id, item_id, minIf(date, stockout = 1) AS first_actual_stockout
          FROM hq.v_inventory WHERE date BETWEEN as_of + 1 AND as_of + 14 GROUP BY ALL)
SELECT store_id, item_id, c.lead_time_days AS lt, i.on_hand, round(d.avg_daily, 2) AS avg_daily,
       coalesce(b.inbound_14d, 0) AS inbound_14d, coalesce(o.overdue_qty, 0) AS overdue_qty,
       floor((i.on_hand + coalesce(b.inbound_14d, 0)) / d.avg_daily) AS days_of_cover,
       as_of + toInt32(days_of_cover) AS projected_stockout,
       nullIf(t.first_actual_stockout, toDate(0)) AS actual_first_stockout
FROM inv i
JOIN hq.v_catalog c USING (store_id, item_id)
JOIN dem d USING (store_id, item_id)
LEFT JOIN inbound b USING (store_id, item_id)
LEFT JOIN overdue o USING (store_id, item_id)
LEFT JOIN truth t USING (store_id, item_id)
WHERE store_id LIKE 'TX%' AND c.cat_id = 'HOUSEHOLD' AND d.avg_daily >= 0.5
  AND (i.on_hand + coalesce(b.inbound_14d, 0)) < 14 * d.avg_daily
  -- actionable only: a PO placed today cannot arrive in time, or supply is already late
  AND (days_of_cover < c.lead_time_days OR coalesce(o.overdue_qty, 0) > 0)
ORDER BY on_hand > 0 DESC, days_of_cover, avg_daily DESC
SETTINGS join_use_nulls = 1"""

ALERT_SUMMARY = f"""
SELECT store_id, count() AS household_items_alerted, countIf(actual_first_stockout IS NOT NULL) AS actually_stocked_out_14d,
       countIf(overdue_qty > 0) AS with_overdue_po, countIf(on_hand > 0) AS still_in_stock_on_as_of
FROM ({ALERT.replace("SETTINGS join_use_nulls = 1", "")}) GROUP BY store_id ORDER BY store_id
SETTINGS join_use_nulls = 1"""


def main() -> None:
    show("Row counts per store database", ROWCOUNTS)
    show("National v_sales total vs hackathon.m5_sales", TOTALS)
    show("Stock identity check (1% sample of item-stores, all days)", IDENTITY)
    show("Share of item-days in stockout per category (all stores, full period)", STOCKOUT_BY_CAT)
    show(
        "TX HOUSEHOLD weekly stockout share around the April 2016 strike", STOCKOUT_BY_STATE_HH_2016
    )
    show(
        f"Demo alert summary: TX HOUSEHOLD items projected to stock out within 14d of {AS_OF}",
        ALERT_SUMMARY,
    )
    show(f"Demo alert detail (top 25 by urgency) as of {AS_OF}", ALERT, limit=25)


if __name__ == "__main__":
    main()
