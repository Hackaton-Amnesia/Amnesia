-- Lot data : hiérarchie M5, stock simulé, séries agrégées.
-- Appliqué par `hack.data.init_schema()` (ou `make data-schema`), après sql/schema.sql.
-- Les chaînes {db} sont remplacées par le nom de la base (CH_DATABASE).

-- Une ligne par série : produit × magasin (level = 'item') ou rayon × magasin (level = 'dept').
-- Les ids sont ceux de M5 : FOODS_3_090_CA_3 (produit), FOODS_3_CA_3 (rayon).
CREATE TABLE IF NOT EXISTS {db}.series_meta
(
    series_id LowCardinality(String),
    item_id   LowCardinality(String),   -- FOODS_3_090, vide pour un rayon
    dept_id   LowCardinality(String),   -- FOODS_3
    cat_id    LowCardinality(String),   -- FOODS | HOBBIES | HOUSEHOLD
    store_id  LowCardinality(String),   -- CA_3
    state_id  LowCardinality(String),   -- CA | TX | WI
    level     LowCardinality(String)    -- item | dept
)
ENGINE = ReplacingMergeTree
ORDER BY series_id;

-- Stock simulé (M5 n'a que des ventes). source = 'synthetic', toujours.
CREATE TABLE IF NOT EXISTS {db}.inventory
(
    store_id   LowCardinality(String),
    item_id    LowCardinality(String),
    as_of      Date,
    on_hand    Float64,
    cover_days UInt8,                    -- jours de couverture tirés pour ce produit × magasin
    source     LowCardinality(String),
    created_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY (as_of, store_id, item_id);

-- Ventes quotidiennes par rayon × magasin (70 séries), calculées en SQL, jamais stockées.
CREATE OR REPLACE VIEW {db}.series_dept_store AS
SELECT
    concat(m.dept_id, '_', m.store_id) AS series_id,
    m.dept_id  AS dept_id,
    any(m.cat_id)   AS cat_id,
    m.store_id AS store_id,
    any(m.state_id) AS state_id,
    r.ts       AS ts,
    sum(r.value) AS value
FROM {db}.raw_series AS r
INNER JOIN {db}.series_meta AS m ON m.series_id = r.series_id
WHERE r.source = 'm5' AND m.level = 'item'
GROUP BY m.dept_id, m.store_id, r.ts;

-- Ventes hebdomadaires (semaine du lundi) par produit × magasin, pour l'horizon de 13 semaines.
-- Pour une date as_of donnée, `hack.data.select_series(freq='W')` recalcule des semaines
-- qui finissent exactement à as_of ; cette vue sert à l'exploration et à l'interface.
CREATE OR REPLACE VIEW {db}.series_weekly AS
SELECT
    series_id,
    toMonday(ts) AS week_start,
    sum(value)   AS value,
    count()      AS n_days
FROM {db}.raw_series
WHERE source = 'm5' AND match(series_id, '^(FOODS|HOBBIES|HOUSEHOLD)_[0-9]+_[0-9]+_(CA|TX|WI)_[0-9]+$')
GROUP BY series_id, week_start;

-- Même chose par rayon × magasin.
CREATE OR REPLACE VIEW {db}.series_dept_store_weekly AS
SELECT
    series_id,
    any(dept_id)  AS dept_id,
    any(cat_id)   AS cat_id,
    any(store_id) AS store_id,
    any(state_id) AS state_id,
    toMonday(ts)  AS week_start,
    sum(value)    AS value,
    count()       AS n_days
FROM {db}.series_dept_store
GROUP BY series_id, week_start;
