"""Live check of the tool harness: one small agent, one real ClickHouse tool.

    MISTRAL_LARGE_MODEL=mistral-small-latest uv run python scripts/harness_demo.py TX_1

Needs MISTRAL_API_KEY, CH_* and LANGFUSE_* in .env. Costs a fraction of a cent on the small model.
Also a template: copy the shape (tools + output model + run_agent) to write a real agent.
"""

import sys

from pydantic import BaseModel

from hack import db
from hack.harness import run_agent, tool
from hack.tracing import langfuse, observe, propagate_attributes


class StoreBrief(BaseModel):
    store_id: str
    top_item_id: str
    units_last_28_days: float
    comment: str


@tool
def top_items(store_id: str, limit: int = 3) -> list[dict]:
    """Best-selling items of one store over the last 28 days of data. store_id looks like TX_1."""
    res = db.client().query(
        "SELECT item_id, sum(sales) AS units FROM hackathon.m5_sales "
        "WHERE store_id = {s:String} "
        "AND date > (SELECT max(date) FROM hackathon.m5_sales) - 28 "
        "GROUP BY item_id ORDER BY units DESC LIMIT {n:UInt8}",
        parameters={"s": store_id, "n": limit},
    )
    return [dict(zip(res.column_names, row, strict=True)) for row in res.result_rows]


@observe(name="harness-demo")
def main(store_id: str) -> None:
    run_id = f"harness-demo-{db.new_id()[:8]}"
    with propagate_attributes(session_id=run_id, tags=["harness-demo"]):
        result = run_agent(
            name="store_brief",
            run_id=run_id,
            system="Tu es un analyste de magasin. Réponds en français, en une phrase.",
            user=f"Quel est le produit le plus vendu du magasin {store_id} ces 28 derniers jours ?",
            tools=[top_items],
            output_model=StoreBrief,
            max_steps=4,
        )
        print("output   :", result.output.model_dump())
        for step in result.steps:
            print(
                f"step     : {step.kind:5} {step.name} {step.arguments} -> {step.result or step.error}"
            )
        print(f"usage    : {result.llm_calls} calls, {result.tokens_in}+{result.tokens_out} tokens")
        print(
            f"cost     : {result.cost_usd} USD (estimate) on {result.model}, {result.duration_ms} ms"
        )
        print("trace    :", langfuse.get_trace_url())
    langfuse.flush()


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "TX_1")
