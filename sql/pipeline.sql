-- Lot forecast : signaux dans {db}, prévisions de stock dans la base de chaque magasin.
-- Appliqué par `hack.forecast.init_schema()` (après sql/schema.sql) pour `signals`.
-- Les chaînes {db} sont remplacées par le nom de la base (CH_DATABASE).
--
-- Stock (append-only, une table par horizon, DANS la base du magasin) :
--   store_ca_1.pred_h1    lendemain (1 pas quotidien)
--   store_ca_1.pred_h7    semaine (7 pas quotidiens)
--   store_ca_1.pred_h28   mois (28 pas quotidiens)
--   store_ca_1.pred_h91   trimestre (13 pas de 7 jours)
-- Même chose pour store_ca_2..4, store_tx_1..3, store_wi_1..3.
-- Créées par `ensure_prediction_tables` (CREATE TABLE IF NOT EXISTS).
-- Chaque exécution AJOUTE des lignes. Rien n'est effacé. ENGINE = MergeTree.
-- ORDER BY (predicted_at, series_id, step).
-- `on_hand_median/q10/q90` = quantiles de stock. `demand_median/q10/q90` = quantiles
-- de ventes. `predicted_at` est l'instant de la prévision.
-- Les anciennes tables {db}.pred_{magasin}_h* ne sont plus alimentées et ne sont pas
-- supprimées.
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
