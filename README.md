# Amnesia — the stock control tower

Built at the **Ahead of Time** hackathon (Mistral × ClickHouse, Paris, 5 December 2026), track 1, "The inventory desk".

Amnesia sees stockouts and overstock coming in a retailer's stores, proposes transfers between stores of the same state and orders to suppliers, and lets nothing go out without a human signature. It runs on the Walmart M5 sales (3,049 products, 10 stores in California, Texas and Wisconsin).

Stack: **Timestral** (forecasts) · **Mistral Large 4** (decides) · **ClickHouse** (stores everything) · **Langfuse** (traces everything).

## Run it

```bash
make install            # uv venv + dependencies (Timestral from GitHub)
cp .env.example .env    # then fill MISTRAL_API_KEY, CH_*, LANGFUSE_*
make api                # API on http://localhost:8000 with mock data: no key, no database needed
make api-real           # same API on ClickHouse + Langfuse + Timestral
make test               # uv run pytest -q
```

```bash
cd web && npm install && cp .env.example .env.local && npm run dev   # interface on http://localhost:3000
```

In `web/.env.local`, `NEXT_PUBLIC_MOCK=1` runs the interface on its own mock data; `NEXT_PUBLIC_API_URL=http://localhost:8000` with `NEXT_PUBLIC_MOCK=0` plugs it into the API.

On the event wifi, use `CH_PORT=443`: port 8443 was blocked.

More: `AGENTS.md` (what we build and the contracts between parts), `docs/API.md` (routes), `docs/HARNESS.md` (how to write an agent), `docs/DATA.md` (data), `demo/SCRIPT.md` (the 5-minute demo).

## How a run goes

`forecasting → state_planning → awaiting_state_approval → supervising → awaiting_supervisor_approval → done`

1. The forecast chain selects series in SQL, calls Timestral on four windows (1 day, 7 days, 28 days, 13 weeks), backtests on the 28 days before the run date, and writes need / surplus signals per product and store.
2. One agent per state reads its signals and proposes transfers. **A human approves, edits or rejects each one.**
3. A supervisor reads the three state reports and proposes supplier orders. **A human approves, edits or rejects each one.**
4. Approved actions are "executed" in a sandbox table. Nothing touches the real world.

At any time, a manager can ask the orchestrator about the run in plain language (`POST /runs/{id}/chat`, screen "Orchestrateur"): state of the run, agents, alerts, decisions, stock, forecasts. It reads the same data as the interface through tools, and it cannot approve or reject anything.

Every run takes a replayed "today" (`as_of`): everything after that date is hidden from the model.

## Rules → where it lives

| Rule | Code |
|---|---|
| 1. Timestral forecasts, Large 4 decides | `src/hack/forecast/` (chain, calendar covariates), `src/hack/llm.py`, `src/hack/harness/` (tool loop) |
| 2. Everything in ClickHouse | `sql/`: `raw_series`, `forecasts` (made_at + model size), `backtests`, `signals`, `agent_outputs`, `actions`, `runs`, `inventory`; one database per store in `scripts/stores/` |
| 3. Everything in Langfuse | one trace per run (`src/hack/api/engine.py`), one span per step, one per tool call (`src/hack/harness/runner.py`), `@observe` on forecast / chat / backtest / actions |
| 4. Backtest and holdout | `src/hack/forecast/run.py` + `src/hack/backtest.py`: 28 hidden days, MASE / WQL / coverage against a 7-day seasonal-naive baseline; scores posted to Langfuse; the series where Timestral is worse than the naive baseline are listed in the run (`backtest.misses`). Jury holdout: `scripts/holdout.py` freezes a forecast, then ingests and scores the jury file (`docs/HOLDOUT.md`) |
| 5. Human approval | `src/hack/api/engine.py` stops at two checkpoints; `POST /actions/{id}/decision` records who decided; `actions` ends at `executed_sandbox` |
| 6. What's new | below |

## Built before vs during event

**Before the event**
- The repo skeleton (first commit): docker-compose with a vendored Langfuse, base schema, thin wrappers around Timestral, Mistral, ClickHouse and Langfuse, a smoke test.
- The Claude Code harness in `.claude/`, `tools/` and `.githooks/` (rules, hooks and helper agents for working as a team). It is tooling: it contains no product code. It comes from a separate repository and was installed here during the event (#11).

**During the event** (5 December, pull request numbers in brackets)
- **Data** — M5 in ClickHouse with its hierarchy, a simulated stock, SQL selection of series that never returns anything after the run date (#10, #16); one ClickHouse database per store plus a head-office database with national views, simulated day by day with reorder points, supplier lead times and disruptions (#18).
- **Forecast** — batched Timestral forecasts on four windows, calendar covariates (SNAP days, 25 December, federal holidays), backtest, need / surplus signals, per-store forecast history (#28), GPU fix (#30), fixes so the chain runs on the real database (#36). A benchmark of which external data helps Timestral on M5 (#12).
- **API** — FastAPI server with a mock engine (#8) and a real engine that orchestrates a run, stops at the two human checkpoints, stores runs and decisions in ClickHouse and traces each run in Langfuse (#15); views for the interface: flow graph, store, department, agent calls, trace tree (#21); stock read from the per-store databases (#22).
- **Tool harness for Mistral agents** — `@tool`, `run_agent`, validated final answer, step and token limits, a Langfuse span per tool call (#9).
- **Interface** — Next.js app: national logistics view, decision map, decision graph, store and department pages with the forecast fan chart, agent console (#14, #34).
- **Agents** — one agent per state and a supervisor on Mistral Large 4, quantities taken from the signals and never from the model (#43); an explicit service level on each supplier order, computed from Timestral's quantiles (#54); fixes on quantities (#58, #60).
- **Late additions** — cost of each Mistral call in Langfuse (#46, #59); a rule-based evaluation of every agent decision, scored in Langfuse before each human checkpoint (#59); a fix for Mistral Large 4, whose answer comes mixed with its reasoning (#52, #53); the orchestrator chat (#52) and its screen (#56); the measured impact of approved actions and the forecast's misses in the API (#55) and on the main screen (#64); the jury holdout procedure (#50); a map drawn without map tiles (#47).
- **Docs** — `AGENTS.md`, the lots, the demo script (#1, #19, #23, #32).

## What is real and what is not

State of `main` on 5 December at 15:40. Update this section if it changes before the demo.

| Part | Status |
|---|---|
| Sales | Real: Walmart M5 |
| Forecasts, backtest, signals | Real: Timestral, through the API. Checked end to end on Texas with the smallest model (Timestral-5M) and 5 products per store and category |
| Stock | **Simulated.** M5 has no inventory. Two simulations exist (`hackathon.inventory` and the per-store databases); the forecast chain reads the first, the interface's stock views read the second |
| State agents and supervisor | Real: Mistral agents, through the API. Checked end to end on Texas (5 products per store and category), with the small model and with Mistral Large 4. Not checked on the three states at full size: the forecast step alone then takes about 25 minutes on a laptop CPU |
| Service level of orders | A business choice set in code (`SERVICE_LEVELS` in `src/hack/agents/tools.py`): 98 % food, 95 % household, 90 % hobbies. The quantity a human approves is unchanged; the service-level quantity is shown next to it |
| Impact figures | Computed from approved actions: stockouts covered, units secured, sales protected at the last known M5 price. They rest on the simulated stock, so they are an estimate of what the decisions cover, not sales that happened |
| Human decisions, sandbox, traces | Real |
| Cost per run | Computed from token counts and the prices written in `src/hack/harness/pricing.py`. It is not a figure billed by Mistral: check the prices on the Mistral console before quoting a cost |
| Actions in the world | None. Everything stops in a sandbox table |
