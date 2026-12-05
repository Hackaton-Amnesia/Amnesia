-- Holdout du jury (règle 4) : les ventes réelles publiées au jugement, et notre note.
-- Appliqué par `scripts/holdout.py` (CREATE TABLE IF NOT EXISTS, rien d'autre).
-- Les chaînes {db} sont remplacées par le nom de la base (CH_DATABASE).
--
-- Ces deux tables sont à part : la prévision ne les lit jamais (`select_series` lit
-- `raw_series`), et `scripts/holdout.py` n'écrit ni dans `m5_sales` ni dans `raw_series`.

-- Ventes du holdout, format long. Recharger le même fichier ne crée pas de doublon :
-- la ligne la plus récente (`loaded_at`) remplace l'ancienne.
CREATE TABLE IF NOT EXISTS {db}.holdout_sales
(
    series_id  LowCardinality(String),      -- produit × magasin, ex. FOODS_3_090_TX_1
    ts         DateTime64(3, 'UTC'),        -- jour, à minuit UTC
    value      Float64,                     -- unités vendues
    loaded_at  DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(loaded_at)
ORDER BY (series_id, ts);

-- Notes : une ligne par série et par modèle, plus la ligne d'ensemble `series_id = '__all__'`
-- (moyenne des séries dont la métrique est finie, comme la carte du backtest).
-- Chaque appel de `score` AJOUTE ses lignes, datées par `scored_at`.
CREATE TABLE IF NOT EXISTS {db}.holdout_scores
(
    run_id            String,
    series_id         LowCardinality(String),
    model_name        LowCardinality(String),   -- ex. mistralai/Timestral-209M | seasonal_naive
    context_end       DateTime64(3, 'UTC'),     -- dernier jour vu par le modèle (as_of)
    holdout_start     Date,
    holdout_end       Date,
    n_series          UInt32,                   -- 1 par série ; nombre de séries pour '__all__'
    n_points          UInt32,                   -- jours comparés
    mae               Float64,
    rmse              Float64,
    mape              Float64,
    mase              Float64,
    wql               Float64,
    coverage_80       Float64,                  -- part des réels entre q10 et q90
    forecast_made_at  DateTime64(3, 'UTC'),     -- quand la prévision a été écrite
    holdout_loaded_at DateTime64(3, 'UTC'),     -- quand le holdout a été chargé
    scored_at         DateTime64(3, 'UTC')
)
ENGINE = MergeTree
ORDER BY (run_id, scored_at, series_id, model_name);
