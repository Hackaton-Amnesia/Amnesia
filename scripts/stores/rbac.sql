-- Least-privilege roles for the per-store layout (LOCAL ClickHouse).
-- Requires a user with access management (GRANT/CREATE ROLE privileges).
-- No passwords here: users are created at runtime (see README), roles + grants only.
-- Apply: clickhouse client --multiquery < scripts/stores/rbac.sql   (as an access-management admin)

-- ---------------------------------------------------------------- roles
DROP ROLE IF EXISTS role_store_director_tx_3, role_state_agent_tx, role_rayon_agent, role_agent_writer;
CREATE ROLE role_store_director_tx_3;
CREATE ROLE role_state_agent_tx;
CREATE ROLE role_rayon_agent;
CREATE ROLE role_agent_writer;

-- ---------------------------------------------------------------- store director TX_3: own store + hq reference
GRANT SELECT ON store_tx_3.* TO role_store_director_tx_3;
GRANT SELECT ON hq.calendar TO role_store_director_tx_3;
GRANT SELECT ON hq.items TO role_store_director_tx_3;
GRANT SELECT ON hq.stores TO role_store_director_tx_3;

-- ---------------------------------------------------------------- state agent TX: the 3 TX stores + hq reference
GRANT SELECT ON store_tx_1.* TO role_state_agent_tx;
GRANT SELECT ON store_tx_2.* TO role_state_agent_tx;
GRANT SELECT ON store_tx_3.* TO role_state_agent_tx;
GRANT SELECT ON hq.calendar TO role_state_agent_tx;
GRANT SELECT ON hq.items TO role_state_agent_tx;
GRANT SELECT ON hq.stores TO role_state_agent_tx;
GRANT SELECT ON hq.suppliers TO role_state_agent_tx;

-- ---------------------------------------------------------------- rayon (department) agent: inventory/sales/catalog everywhere
GRANT SELECT ON store_ca_1.inventory TO role_rayon_agent;
GRANT SELECT ON store_ca_1.sales TO role_rayon_agent;
GRANT SELECT ON store_ca_1.catalog TO role_rayon_agent;
GRANT SELECT ON store_ca_2.inventory TO role_rayon_agent;
GRANT SELECT ON store_ca_2.sales TO role_rayon_agent;
GRANT SELECT ON store_ca_2.catalog TO role_rayon_agent;
GRANT SELECT ON store_ca_3.inventory TO role_rayon_agent;
GRANT SELECT ON store_ca_3.sales TO role_rayon_agent;
GRANT SELECT ON store_ca_3.catalog TO role_rayon_agent;
GRANT SELECT ON store_ca_4.inventory TO role_rayon_agent;
GRANT SELECT ON store_ca_4.sales TO role_rayon_agent;
GRANT SELECT ON store_ca_4.catalog TO role_rayon_agent;
GRANT SELECT ON store_tx_1.inventory TO role_rayon_agent;
GRANT SELECT ON store_tx_1.sales TO role_rayon_agent;
GRANT SELECT ON store_tx_1.catalog TO role_rayon_agent;
GRANT SELECT ON store_tx_2.inventory TO role_rayon_agent;
GRANT SELECT ON store_tx_2.sales TO role_rayon_agent;
GRANT SELECT ON store_tx_2.catalog TO role_rayon_agent;
GRANT SELECT ON store_tx_3.inventory TO role_rayon_agent;
GRANT SELECT ON store_tx_3.sales TO role_rayon_agent;
GRANT SELECT ON store_tx_3.catalog TO role_rayon_agent;
GRANT SELECT ON store_wi_1.inventory TO role_rayon_agent;
GRANT SELECT ON store_wi_1.sales TO role_rayon_agent;
GRANT SELECT ON store_wi_1.catalog TO role_rayon_agent;
GRANT SELECT ON store_wi_2.inventory TO role_rayon_agent;
GRANT SELECT ON store_wi_2.sales TO role_rayon_agent;
GRANT SELECT ON store_wi_2.catalog TO role_rayon_agent;
GRANT SELECT ON store_wi_3.inventory TO role_rayon_agent;
GRANT SELECT ON store_wi_3.sales TO role_rayon_agent;
GRANT SELECT ON store_wi_3.catalog TO role_rayon_agent;
-- national read views (SQL SECURITY INVOKER by default: the underlying store grants above still apply)
GRANT SELECT ON hq.all_inventory TO role_rayon_agent;
GRANT SELECT ON hq.all_sales TO role_rayon_agent;
GRANT SELECT ON hq.all_catalog TO role_rayon_agent;
GRANT SELECT ON hq.v_inventory TO role_rayon_agent;
GRANT SELECT ON hq.v_sales TO role_rayon_agent;
GRANT SELECT ON hq.v_catalog TO role_rayon_agent;
GRANT SELECT ON hq.calendar TO role_rayon_agent;
GRANT SELECT ON hq.items TO role_rayon_agent;
GRANT SELECT ON hq.stores TO role_rayon_agent;

-- Optional example: restrict a rayon agent to one department via a row policy on catalog.
-- (Left commented: with users_without_row_policies_can_read_rows=0 a policy would hide rows from other users.)
-- CREATE ROW POLICY IF NOT EXISTS rayon_household_only ON store_tx_3.catalog
--     FOR SELECT USING cat_id = 'HOUSEHOLD' TO role_rayon_agent;

-- ---------------------------------------------------------------- agent writer: can only append proposed actions
GRANT INSERT ON hq.actions TO role_agent_writer;

-- ---------------------------------------------------------------- example users (one per role), created at runtime:
--   CREATE USER u_director_tx_3 IDENTIFIED WITH sha256_password BY '<random, never stored>' DEFAULT ROLE role_store_director_tx_3;
--   GRANT role_store_director_tx_3 TO u_director_tx_3;   (same pattern for the other roles)

SHOW GRANTS FOR role_store_director_tx_3;
SHOW GRANTS FOR role_state_agent_tx;
SHOW GRANTS FOR role_rayon_agent;
SHOW GRANTS FOR role_agent_writer;
