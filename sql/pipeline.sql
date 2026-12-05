-- Lot forecast : signaux, et historique des prévisions par magasin.
-- Appliqué par `hack.forecast.init_schema()` (après sql/schema.sql) pour `signals`.
-- Les chaînes {db} sont remplacées par le nom de la base (CH_DATABASE).
--
-- Historique par magasin et par horizon (append-only, créé à la volée) :
--   {db}.pred_{store_id}_h{horizon}
--   store_id ne contient que [A-Za-z0-9_] (ex. CA_1, TX_3, WI_2).
--   horizon vaut 1, 7, 28 ou 91 jours :
--     pred_CA_1_h1   lendemain (1 pas quotidien)
--     pred_CA_1_h7   semaine (7 pas quotidiens)
--     pred_CA_1_h28  mois (28 pas quotidiens)
--     pred_CA_1_h91  trimestre (13 pas de 7 jours)
-- Chaque exécution AJOUTE des lignes. Rien n'est effacé.
-- Clé primaire ClickHouse = ORDER BY (predicted_at, series_id, step).
-- `predicted_at` est l'instant de la prévision, le même que `forecasts.made_at`.
-- Colonnes : run_id, series_id, item_id, cat_id, dept_id, state_id, store_id,
-- horizon_days, step, ts, median, q10, q90, forecast_id, model_name, model_size,
-- purpose ('live'), predicted_at, updated_at.
-- ENGINE = MergeTree
-- ORDER BY (predicted_at, series_id, step)
--
-- L'audit partagé reste `forecasts` (un forecast_id par série et par horizon,
-- une ligne par pas) pour que l'API groupe les longueurs 28 et 13.
--
-- Signaux : une ligne par série et par exécution, horizon 28 jours.
-- gap = on_hand − demande : négatif = besoin, positif = excédent.
CREATE TABLE IF NOT EXISTS {db}.signals
(
    run_id            String,
    state_id          LowCardinality(String),
    store_id          LowCardinality(String),
    cat_id            LowCardinality(String),
    item_id           LowCardinality(String),
    series_id         LowCardinality(String),
    horizon_days      UInt16,
    demand_median     Float64,
    demand_q90        Float64,
    on_hand           Float64,
    gap_median        Float64,
    gap_q90           Float64,
    kind              LowCardinality(String),   -- need | surplus | ok
    days_to_stockout  Nullable(UInt16),
    reliability       LowCardinality(String),   -- reliable | watch | unreliable
    forecast_id       UUID,
    created_at        DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = MergeTree
ORDER BY (run_id, series_id, horizon_days);
