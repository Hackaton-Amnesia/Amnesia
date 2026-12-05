"""Harness tests with a scripted fake model: no network, no database, no tracing."""

import os

os.environ["LANGFUSE_TRACING_ENABLED"] = "false"

import json

import pytest
from pydantic import BaseModel

from hack.harness import (
    BudgetExceeded,
    InvalidOutput,
    LLMReply,
    MaxStepsExceeded,
    ToolCall,
    cost_usd,
    run_agent,
    tool,
)


class Report(BaseModel):
    summary: str
    qty: int


@tool
def get_stock(store: str, item: str = "A") -> dict:
    """Stock on hand for one item in one store."""
    if store == "BOOM":
        raise RuntimeError("database down")
    return {"store": store, "item": item, "on_hand": 42}


class FakeLLM:
    """Replays scripted replies and records what the harness sent."""

    def __init__(self, *replies: LLMReply):
        self.replies, self.seen = list(replies), []

    def __call__(self, messages, tools):
        self.seen.append(([dict(m) for m in messages], tools))
        return self.replies.pop(0)


def call(name: str, **args) -> LLMReply:
    return LLMReply(
        "", [ToolCall(f"id_{name}", name, json.dumps(args))], 100, 20, "mistral-large-4"
    )


def final(**args) -> LLMReply:
    return call("final_answer", **args)


def run(llm, **kwargs):
    defaults = {"name": "t", "run_id": "r", "system": "s", "user": "u"}
    defaults |= {"tools": [get_stock], "output_model": Report}
    return run_agent(llm=llm, **{**defaults, **kwargs})


def test_tool_schema_comes_from_signature_and_docstring():
    fn = get_stock.schema["function"]
    assert (
        fn["name"] == "get_stock"
        and fn["description"] == "Stock on hand for one item in one store."
    )
    assert fn["parameters"]["required"] == ["store"]
    assert fn["parameters"]["properties"]["item"] == {
        "default": "A",
        "title": "Item",
        "type": "string",
    }
    assert get_stock("TX_1")["on_hand"] == 42, "a tool stays a normal function"


def test_tool_needs_a_docstring():
    with pytest.raises(ValueError, match="docstring"):

        @tool
        def nope(x: int) -> int:
            return x


def test_loop_runs_tool_then_validates_final_answer():
    llm = FakeLLM(call("get_stock", store="TX_1"), final(summary="ok", qty=42))
    res = run(llm)
    assert res.output == Report(summary="ok", qty=42)
    assert [(s.kind, s.name) for s in res.steps] == [
        ("tool", "get_stock"),
        ("final", "final_answer"),
    ]
    assert json.loads(res.steps[0].result)["on_hand"] == 42
    assert (res.llm_calls, res.tokens_in, res.tokens_out) == (2, 200, 40)
    assert res.cost_usd == pytest.approx((200 * 0.70 + 40 * 2.10) / 1e6, abs=1e-6)
    # the tool result went back to the model, tied to the call that asked for it
    sent = llm.seen[1][0]
    assert sent[-1]["role"] == "tool" and sent[-1]["tool_call_id"] == "id_get_stock"
    assert sent[-2]["tool_calls"][0]["function"]["name"] == "get_stock"
    # the model was offered the business tool and the final_answer tool
    assert [t["function"]["name"] for t in llm.seen[0][1]] == ["get_stock", "final_answer"]


def test_tool_error_goes_back_to_the_model_instead_of_crashing():
    llm = FakeLLM(call("get_stock", store="BOOM"), final(summary="indisponible", qty=0))
    res = run(llm)
    assert "database down" in res.steps[0].error
    assert llm.seen[1][0][-1]["content"].startswith("ERREUR : RuntimeError : database down")
    assert res.output.qty == 0


def test_unknown_tool_and_bad_arguments_are_refused():
    llm = FakeLLM(call("drop_table"), call("get_stock", shop="TX_1"), final(summary="ok", qty=1))
    res = run(llm)
    assert "outil inconnu" in res.steps[0].error and "get_stock" in res.steps[0].error
    assert "arguments invalides" in res.steps[1].error
    assert res.output.qty == 1


def test_invalid_final_answer_gets_exactly_one_retry():
    res = run(FakeLLM(final(summary="ok", qty="beaucoup"), final(summary="ok", qty=3)))
    assert res.output.qty == 3 and [s.kind for s in res.steps] == ["retry", "final"]
    with pytest.raises(InvalidOutput, match="after one retry"):
        run(FakeLLM(final(summary="ok"), final(qty="x")))


def test_final_answer_as_json_text_is_accepted():
    reply = LLMReply('```json\n{"summary": "ok", "qty": 7}\n```', [], 10, 5, "mistral-small-latest")
    assert run(FakeLLM(reply)).output.qty == 7
    with pytest.raises(InvalidOutput):
        run(FakeLLM(LLMReply("voilà", [], 1, 1), LLMReply("toujours pas du JSON", [], 1, 1)))


def test_free_text_output_when_no_output_model():
    res = run(FakeLLM(LLMReply("bonjour", [], 5, 2, "mistral-small-latest")), output_model=None)
    assert res.output == "bonjour"


def test_max_steps_stops_a_looping_agent():
    llm = FakeLLM(*[call("get_stock", store="TX_1") for _ in range(5)])
    with pytest.raises(MaxStepsExceeded):
        run(llm, max_steps=3)
    assert len(llm.seen) == 3


def test_token_budget_stops_the_agent():
    llm = FakeLLM(*[call("get_stock", store="TX_1") for _ in range(5)])
    with pytest.raises(BudgetExceeded):
        run(llm, max_total_tokens=200)
    assert len(llm.seen) == 2, "120 tokens per call: the third call is never made"


def test_long_tool_results_are_truncated():
    @tool
    def big() -> str:
        """Returns a lot of text."""
        return "x" * 50_000

    res = run(FakeLLM(call("big"), final(summary="ok", qty=1)), tools=[big])
    assert len(res.steps[0].result) < 13_000 and "tronqué" in res.steps[0].result


def test_cost_is_none_for_a_model_without_a_known_price(monkeypatch):
    assert cost_usd("mystery-model", 1000, 1000) is None
    monkeypatch.setenv("HACK_PRICES", '{"mystery": [1, 2]}')
    assert cost_usd("mystery-model", 1_000_000, 1_000_000) == 3
