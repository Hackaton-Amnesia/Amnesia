# Per-store databases ("faussement réel" retail layout)

M5 Walmart data split into **one ClickHouse database per store** (each store's POS/WMS system), plus a
head-office database `hq`. Sales are real M5. Inventory, purchase orders, receipts and all reference
metadata are **simulated / fictitious**. LOCAL docker ClickHouse only. `hackathon.*` is only read.

## Run

```sh
uv run python scripts/stores/build_store_dbs.py   # ~30 s, idempotent (DROP/CREATE 11 DBs)
uv run python scripts/stores/sanity_checks.py     # ~1 min
# RBAC: needs a user with access management (the local `clickhouse` user does NOT have it, see Gaps)
clickhouse client --multiquery < scripts/stores/rbac.sql
uv run python scripts/stores/rbac_check.py        # allowed/denied demo per role
```

## Layout

`store_ca_1..4`, `store_tx_1..3`, `store_wi_1..3`. The schema is the same in each:

| table | content |
|---|---|
| `catalog` | item_id, dept_id, cat_id, lead_time_days, reorder_point, order_up_to, shelf_capacity (policy derived from the item's demand at that store) |
| `sales` | date, item_id, units (= M5 sales, rows with units > 0 only), unit_price (m5_prices via wm_yr_wk), revenue |
| `inventory` | daily end-of-day on_hand, on_order, stockout. Rows only start once the item is listed (first M5 sale) |
| `purchase_orders` | po_id, order_date, item_id, qty, expected_date, received_date (NULL if after 2016-05-22), supplier_id |
| `receipts` | date, item_id, qty, source='supplier', po_id, delay_days (actual minus expected) |
| `transfers` | empty, to be filled by approved agent actions |

`hq`: `stores` (fictitious city, opening date, surface and manager), `items`, `calendar` (copy of m5_calendar),
`suppliers` (fictitious), `actions` (same layout as `hackathon.actions`, the agent write target), and the national views:
`hq.all_<t>` = `Merge(REGEXP('^store_'), '^<t>$')` + `hq.v_<t>` = `SELECT upper(replaceOne(_database,'store_','')) AS store_id, *`
for sales, inventory, receipts, catalog, purchase_orders and transfers. Tested on ClickHouse 26.3. The views are SQL SECURITY
INVOKER (the server default), so the caller's grants on the store tables still apply.

## What is simulated

One pass per store, a loop over the 1941 days, numpy across all 3049 items (seed `20160424`):
- launch day = first M5 sale. Opening stock = 14 days of mean demand (capped by shelf).
- each day: receipts arrive → `sold = min(M5 units, on_hand)` → `on_hand -= sold`. The **M5 sales are never modified**:
  a stockout day can still carry M5 sales (the "faussement réel" compromise).
- `stockout = 1` when the shelf is empty at end of day or demand was not fully served.
- (s,S) review: if `on_hand + on_order <= reorder_point`, a PO is placed for `order_up_to - (on_hand + on_order)`.
- lead time by category: FOODS 2–3 d, HOBBIES 4–6 d, HOUSEHOLD 5–7 d. `reorder_point = μ·LT + 1.65·σ·√LT`,
  `order_up_to = reorder_point + U(10,14)·μ`, `shelf_capacity = order_up_to × U(1.15,1.4)`.
- supplier delay: 7% of POs are 2–6 d late, 10% get a 1-day slip. Injected disruptions:
  **TX_1/TX_3 HOUSEHOLD supplier strike** (POs placed 2016-04-14 → 05-06 are held until ~2016-05-10–14),
  TX_2 HOUSEHOLD carrier backlog (Apr 11–22, +5–8 d), WI winter storm (Jan 2014), CA FOODS Thanksgiving crunch (Nov 2013),
  CA_3/CA_4 HOBBIES port congestion (Feb 2015).
- Stock identity holds exactly: `on_hand_t = on_hand_{t-1} − min(units_t, on_hand_{t-1}+receipts_t) + receipts_t`.

## Demo alert (as_of 2016-04-24)

In `sanity_checks.py` (`ALERT`): cover = (on_hand + POs due within 14 d and not yet received) / mean daily sales
over the last 28 d. An item is flagged if cover < 14 d **and** (cover < its lead time **or** it has an overdue PO).
Overdue POs count as zero inbound. Column `actual_first_stockout` gives the simulated truth, for checking.

## Gaps

- The local `clickhouse` user (defined in users.xml) has no access management, so `CREATE ROLE`/`GRANT` are refused.
  `rbac.sql` was checked with `clickhouse local` inside the container, where it runs and `SHOW GRANTS` prints the
  expected grants. It has not been applied on the server. To enable it, add
  `CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: 1` to the clickhouse service and recreate it, then run `rbac.sql` and `rbac_check.py`.
- A restricted role that reads `hq.v_*` reaches into every `store_*` table, so it needs grants on all of them.
  For that reason only `role_rayon_agent` gets the national views.
- No transfers, no lost-sales censoring of the M5 sales, and no seasonality in the policy parameters (static μ/σ over the full history).

## Cible et prérequis (dépôt Amnesia)
- Lit `hackathon.m5_sales`, `hackathon.m5_prices`, `hackathon.m5_calendar` (déjà chargées dans le service ClickHouse « Amnesia »).
- Cible = `CH_*` du `.env`. Hors `localhost`, le script **refuse** de supprimer / recréer les 11 bases sans `STORES_ALLOW_REMOTE=1` : à lancer une seule fois sur le Cloud, après accord de l'équipe.
- Rôles (`rbac.sql`) : exigent un utilisateur qui gère les accès. Sur ClickHouse Cloud, l'utilisateur `default` le peut ; en Docker local, ajouter `CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: 1` au service clickhouse.
