-- Lot api : une ligne par exécution. `payload` est l'état complet en JSON, tel que
-- l'API le renvoie, pour retrouver les exécutions après un redémarrage du serveur.
-- Appliqué au démarrage du serveur quand HACK_ENGINE=real. {db} = CH_DATABASE.
CREATE TABLE IF NOT EXISTS {db}.runs
(
    run_id     String,
    as_of      Date,
    status     LowCardinality(String),
    created_at DateTime64(3, 'UTC'),
    updated_at DateTime64(3, 'UTC'),
    trace_id   String,
    cost_usd   Float64,
    payload    String
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY run_id;
