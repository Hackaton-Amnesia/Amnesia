# Amnesia — the stock control tower

Built at the **Ahead of Time** hackathon (Mistral × ClickHouse, Paris, 5 December 2026), track 1, "The inventory desk".

Amnesia sees stockouts and overstock coming in a retailer's stores, proposes transfers between stores of the same state and orders to suppliers, and lets nothing go out without a human signature. It runs on the Walmart M5 sales (3,049 products, 10 stores in California, Texas and Wisconsin).

Stack: **Timestral** (forecasts) · **Mistral Large 4** (decides) · **ClickHouse** (stores everything) · **Langfuse** (traces everything).

## Langfuse

- Project: https://cloud.langfuse.com/project/cmxaa33u402n4ad0es3al5f9w
- One complete run, Texas, from forecast to both human approvals (run `906dfb40`): https://cloud.langfuse.com/project/cmxaa33u402n4ad0es3al5f9w/traces/79938bf8d05b58cce4e3f7f4ace07139

Every run has one trace, with one span per step and per tool call, its latency, its cost and its scores. The API returns the link of each run's trace in `langfuse_trace_url`.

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

Every run takes a replayed "today" (`as_of`): everything after that date is hidden from the model.

## Rules → where it lives

| Rule | Code |
|---|---|
| 1. Timestral forecasts, Large 4 decides | `src/hack/forecast/` (chain, calendar covariates); `src/hack/agents/` (three state agents and a supervisor on Mistral Large 4: the model chooses, every quantity comes from the forecasts); `src/hack/llm.py`; `src/hack/harness/` (tool loop) |
| 2. Everything in ClickHouse | `sql/`: `raw_series`, `forecasts` (made_at + model size), `backtests`, `signals`, `agent_outputs`, `actions`, `runs`, `inventory`; one database per store in `scripts/stores/` |
| 3. Everything in Langfuse | one trace per run (`src/hack/api/engine.py`), one span per step, one per tool call (`src/hack/harness/runner.py`), `@observe` on forecast / chat / backtest / actions; a test fails if a model is called outside these functions (`tests/test_tracing_rule.py`); scores per run: backtest metrics, `policy_compliance` (rule checks on every proposed action, `src/hack/api/evals.py`), human approval rate, cost |
| 4. Backtest | `src/hack/forecast/run.py` + `src/hack/backtest.py`: 28 hidden days, MASE / WQL / coverage against a 7-day seasonal-naive baseline; scores posted to Langfuse; the series worse than the baseline are listed in each run. Jury holdout: `scripts/holdout.py` (ingest, forecast with the frozen chain, score), steps in `docs/HOLDOUT.md` |
| 5. Human approval | `src/hack/api/engine.py` stops at two checkpoints; `POST /actions/{id}/decision` records who decided; `actions` ends at `executed_sandbox` |
| 6. What's new | below |

## Built before vs during event

**Before the event**
- The repo skeleton (first commit): docker-compose with a vendored Langfuse, base schema, thin wrappers around Timestral, Mistral, ClickHouse and Langfuse, a smoke test.
- The Claude Code harness in `.claude/`, `tools/` and `.githooks/` (rules, hooks and helper agents for working as a team). It is tooling: it contains no product code. It comes from a separate repository and was installed here during the event (#11).

**During the event** (5 December, pull request numbers in brackets)
- **Data** — M5 in ClickHouse with its hierarchy, a simulated stock, SQL selection of series that never returns anything after the run date (#10, #16); one ClickHouse database per store plus a head-office database with national views, simulated day by day with reorder points, supplier lead times and disruptions (#18).
- **Forecast** — batched Timestral forecasts on four windows, calendar covariates (SNAP days, 25 December, federal holidays), backtest, need / surplus signals, per-store forecast history (#28), GPU fix (#30), fixes so the chain runs on the real database (#36, #53, #57). Stock forecasts in each store database (#44). A benchmark of which external data helps Timestral on M5 (#12).
- **API** — FastAPI server with a mock engine (#8) and a real engine that orchestrates a run, stops at the two human checkpoints, stores runs and decisions in ClickHouse and traces each run in Langfuse (#15); views for the interface: flow graph, store, department, agent calls, trace tree (#21); stock read from the per-store databases (#22).
- **Tool harness for Mistral agents** — `@tool`, `run_agent`, validated final answer, step and token limits, a Langfuse span per tool call (#9).
- **Agents** — three state agents (California, Texas, Wisconsin) that propose transfers between stores of their state, never food, and a supervisor that turns what is left into supplier orders, rejected transfers included (#43, #40). Explicit service level per category on orders: food 98 %, household 95 %, hobbies 90 % (#54). Fixes: Mistral Large 4's reasoning was mixed into its answer (#52, #53), a transfer's q90 never below its median (#58), the supervisor counts the quantity the human signed off (#60).
- **Decision and impact** — per run: needs covered, units secured and revenue protected at M5 prices (#55). Human instructions for each agent, and a read-only chat with the orchestrator about a run (#45, #52, #56).
- **Observability** — cost of every Mistral call sent to Langfuse, scores per run, rule checks on every proposed action (#46, #59). Jury holdout tooling (#50).
- **Interface** — Next.js app: national logistics view, decision map, decision graph, store and department pages with the forecast fan chart, agent console (#14, #34).
- **Docs** — `AGENTS.md`, the lots, the demo script (#1, #19, #23, #32).

## What is real and what is not

State of `main` on 5 December at 15:40. Update this section if it changes before the demo.

| Part | Status |
|---|---|
| Sales | Real: Walmart M5 |
| Forecasts, backtest, signals | Real: Timestral, through the API. Checked end to end on Texas only, with the smallest model (Timestral-5M) and 5 products per store and category: 45 series, MASE 1.21 against 1.67 for the seasonal-naive baseline, 80 % interval covering 81 % of the hidden days |
| Stock | **Simulated.** M5 has no inventory. Two simulations exist (`hackathon.inventory` and the per-store databases); the forecast chain reads the first by default (`HACK_STOCK_SOURCE`), the interface's stock views read the second. Units and dollars of impact are measured on this simulated stock |
| State agents and supervisor | Real: Mistral Large 4, three state agents and a supervisor. Checked end to end on Texas (run `906dfb40`, 15:43): 3 transfers proposed, one approved, one edited, one rejected by a human, then 6 supplier orders that account for those decisions, each with its service-level quantity |
| Service levels | Targets per category (98 / 95 / 90 %) are our choice, not a client's; one line to change in `src/hack/agents/tools.py` |
| Human decisions, sandbox, traces | Real |
| Cost per run | Tokens are real (from Mistral's response); dollars are tokens × public list prices in `src/hack/harness/pricing.py`, not an invoice. $0.021 for the Texas run `906dfb40` (12,795 input and 5,545 output tokens at $0.70 / $2.10 per million) |
| Jury holdout | Tooling ready (`scripts/holdout.py`), not run: the data is released at judging time |
| Actions in the world | None. Everything stops in a sandbox table |
