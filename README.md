# Mistral ahead-of-time hackathon — setup

Stack: **Timestral** (forecasts) · **Mistral Large 4** (decides) · **ClickHouse** (stores all) · **Langfuse** (traces all).

## Start

```bash
make up        # Langfuse UI http://localhost:3000 (login: LANGFUSE_INIT_USER_* in .env)
make install   # uv venv + deps (timestral from GitHub)
# put MISTRAL_API_KEY in .env
make smoke     # end-to-end: data -> ClickHouse -> Timestral backtest -> Mistral -> pending action -> trace
make approve   # human approves/rejects proposed actions (sandbox execution)
make ch        # ClickHouse SQL shell (db: hackathon)
```

Hackathon gives ClickHouse Cloud / Langfuse Cloud creds? Swap `CH_*` / `LANGFUSE_*` in `.env`, skip `make up`.

## Rules -> where it lives

| Rule | Code |
|---|---|
| 1. Timestral forecasts, Large 4 decides | `src/hack/forecast.py`, `src/hack/llm.py` |
| 2. Everything in ClickHouse | `sql/schema.sql`: `raw_series`, `forecasts` (made_at + model_size), `agent_outputs`, `backtests`, `actions` |
| 3. Everything in Langfuse | `@observe` on forecast / chat / backtest / actions (`src/hack/tracing.py`) |
| 4. Backtest | `src/hack/backtest.py`: hide last H points, MAE/RMSE/MAPE/MASE/WQL/coverage vs seasonal-naive |
| 5. Human approval | `src/hack/actions.py` + `scripts/approve.py`: agent proposes, human decides, sandbox executes |
| 6. What's new | see below |

## Built before vs during event

- **Before (setup scaffold)**: this repo skeleton — docker-compose (vendored Langfuse), schema, wrappers, smoke test.
- **During event**: _fill in_.
