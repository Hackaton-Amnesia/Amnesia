"""End-to-end check of the 4 mandatory pieces. Run: make smoke

1. ClickHouse reachable + schema
2. Synthetic series -> raw_series
3. Timestral backtest (forecast never-seen window, score vs seasonal naive)
4. Mistral Large 4 reads the result and proposes an action (pending human approval)
5. Everything under one Langfuse trace
"""

import sys

import numpy as np
import pandas as pd

from hack import actions, db
from hack.backtest import run_backtest
from hack.config import settings
from hack.tracing import langfuse, observe, propagate_attributes, trace_id


def synthetic(series_id: str = "synthetic_load", n: int = 24 * 60) -> pd.DataFrame:
    rng = np.random.default_rng(0)
    t = np.arange(n)
    y = 100 + 0.01 * t + 15 * np.sin(2 * np.pi * t / 24) + 5 * np.sin(2 * np.pi * t / 168)
    y += rng.normal(0, 2, n)
    ts = pd.date_range("2026-09-01", periods=n, freq="h", tz="UTC")
    return pd.DataFrame({"series_id": series_id, "ts": ts, "value": y})


@observe(name="smoke-test")
def main() -> None:
    run_id = db.new_id()[:8]
    with propagate_attributes(session_id=f"smoke-{run_id}", tags=["smoke"]):
        print(
            f"[1] ClickHouse {settings.ch_host}:{settings.ch_port} ->",
            db.client().command("SELECT version()"),
        )
        db.init_schema()

        n = db.insert_series(synthetic(), source="synthetic")
        print(f"[2] inserted {n} rows")

        print(f"[3] backtest with {settings.timestral_model} (first run downloads weights)...")
        res = run_backtest("synthetic_load", horizon=48, run_id=run_id, season=24)
        print("    timestral     ", {k: round(v, 3) for k, v in res["timestral"].items()})
        print("    seasonal_naive", {k: round(v, 3) for k, v in res["seasonal_naive"].items()})

        if not settings.mistral_api_key:
            print("[4] SKIP Mistral: MISTRAL_API_KEY empty")
        else:
            from hack.llm import chat

            out = chat(
                [
                    {
                        "role": "system",
                        "content": "You are an operations agent. Answer JSON: "
                        '{"summary": str, "action": {"kind": "ticket", "title": str, "body": str}}',
                    },
                    {
                        "role": "user",
                        "content": f"Backtest result: {res}. Summarise accuracy and "
                        "propose one follow-up ticket.",
                    },
                ],
                agent="smoke_analyst",
                run_id=run_id,
                json_mode=True,
            )
            import json

            decision = json.loads(out["content"])
            aid = actions.propose(
                run_id=run_id,
                kind="ticket",
                payload=decision.get("action", {}),
                rationale=decision.get("summary", ""),
            )
            print(f"[4] {settings.mistral_model}: {decision.get('summary', '')[:120]}")
            print(f"    action {aid} pending -> approve with: make approve")

    print(f"[5] Langfuse trace: {langfuse.get_trace_url() or trace_id()}")


if __name__ == "__main__":
    try:
        main()
    finally:
        langfuse.flush()
    sys.exit(0)
