-- Rule 2: everything lands in ClickHouse.
CREATE DATABASE IF NOT EXISTS hackathon;

-- Raw time series (public or synthetic). One row per (series, timestamp).
CREATE TABLE IF NOT EXISTS hackathon.raw_series
(
    series_id   LowCardinality(String),
    ts          DateTime64(3, 'UTC'),
    value       Float64,
    source      LowCardinality(String),
    ingested_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(ingested_at)
ORDER BY (series_id, ts);

-- Every forecast: when made, which Timestral size, full quantile fan.
CREATE TABLE IF NOT EXISTS hackathon.forecasts
(
    forecast_id     UUID,
    run_id          String,
    series_id       LowCardinality(String),
    made_at         DateTime64(3, 'UTC'),
    model_name      LowCardinality(String),   -- e.g. mistralai/Timestral-209M
    model_size      LowCardinality(String),   -- 5M | 28M | 123M | 209M | baseline
    context_end     DateTime64(3, 'UTC'),     -- last timestamp the model saw
    context_length  UInt32,
    step            UInt32,                   -- 1..horizon
    ts              DateTime64(3, 'UTC'),     -- target timestamp
    median          Float64,
    quantile_levels Array(Float32),
    quantiles       Array(Float64),
    purpose         LowCardinality(String),   -- live | backtest | holdout
    trace_id        String
)
ENGINE = MergeTree
ORDER BY (series_id, made_at, step);

-- Every agent (Mistral Large 4) output.
CREATE TABLE IF NOT EXISTS hackathon.agent_outputs
(
    output_id  UUID,
    run_id     String,
    agent      LowCardinality(String),
    created_at DateTime64(3, 'UTC'),
    model      LowCardinality(String),
    input      String,
    output     String,
    input_tokens  UInt32,
    output_tokens UInt32,
    trace_id   String
)
ENGINE = MergeTree
ORDER BY (agent, created_at);

-- Rule 4: backtest scores on windows the model never saw.
CREATE TABLE IF NOT EXISTS hackathon.backtests
(
    backtest_id  UUID,
    run_id       String,
    series_id    LowCardinality(String),
    model_name   LowCardinality(String),
    cutoff       DateTime64(3, 'UTC'),
    horizon      UInt32,
    mae          Float64,
    rmse         Float64,
    mape         Float64,
    mase         Float64,
    wql          Float64,          -- weighted quantile loss (probabilistic)
    coverage_80  Float64,          -- share of actuals inside q10..q90
    created_at   DateTime64(3, 'UTC'),
    trace_id     String
)
ENGINE = MergeTree
ORDER BY (series_id, created_at);

-- Rule 5: nothing touches real world unsupervised. Agent proposes, human approves.
-- Status changes = new row with higher version (ReplacingMergeTree keeps latest).
CREATE TABLE IF NOT EXISTS hackathon.actions
(
    action_id   UUID,
    run_id      String,
    kind        LowCardinality(String),   -- ticket | order | message
    payload     String,                   -- JSON
    rationale   String,
    status      Enum8('pending' = 1, 'approved' = 2, 'rejected' = 3, 'executed_sandbox' = 4),
    decided_by  String,
    created_at  DateTime64(3, 'UTC'),
    version     DateTime64(3, 'UTC'),
    trace_id    String
)
ENGINE = ReplacingMergeTree(version)
ORDER BY action_id;
