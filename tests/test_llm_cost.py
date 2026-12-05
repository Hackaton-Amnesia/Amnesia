"""Coût envoyé à Langfuse par `hack.llm.chat` : faux client Mistral, faux Langfuse, pas de réseau."""

import os

os.environ["LANGFUSE_TRACING_ENABLED"] = "false"

from types import SimpleNamespace

import pytest

from hack import llm
from hack.harness.pricing import cost_details, cost_usd


def fake_response(model: str, tokens_in: int, tokens_out: int) -> SimpleNamespace:
    message = SimpleNamespace(content="ok", tool_calls=None)
    usage = SimpleNamespace(prompt_tokens=tokens_in, completion_tokens=tokens_out)
    return SimpleNamespace(model=model, choices=[SimpleNamespace(message=message)], usage=usage)


@pytest.fixture
def sent(monkeypatch):
    """Lance `chat` sur une réponse Mistral factice et rend ce que Langfuse a reçu."""
    monkeypatch.delenv("HACK_PRICES", raising=False)
    monkeypatch.setattr(llm.db, "log_agent_output", lambda **kwargs: None)
    monkeypatch.setattr(llm, "trace_id", lambda: "")

    def run(model: str, tokens_in: int, tokens_out: int) -> dict:
        captured: dict = {}
        resp = fake_response(model, tokens_in, tokens_out)
        mistral = SimpleNamespace(chat=SimpleNamespace(complete=lambda **kwargs: resp))
        monkeypatch.setattr(llm, "client", lambda: mistral)
        monkeypatch.setattr(
            llm,
            "langfuse",
            SimpleNamespace(update_current_generation=lambda **kwargs: captured.update(kwargs)),
        )
        out = llm.chat([{"role": "user", "content": "bonjour"}], agent="t", run_id="r")
        assert out["content"] == "ok" and out["tool_calls"] == [] and out["raw"] is resp
        return captured

    return run


def test_known_model_sends_cost_to_langfuse(sent):
    got = sent("mistral-small-latest", 1000, 200)
    assert got["model"] == "mistral-small-latest"
    assert got["usage_details"] == {"input": 1000, "output": 200}
    cost = got["cost_details"]
    assert cost["input"] == pytest.approx(1000 * 0.15 / 1e6)
    assert cost["output"] == pytest.approx(200 * 0.60 / 1e6)
    assert cost["total"] == pytest.approx((1000 * 0.15 + 200 * 0.60) / 1e6)
    assert cost["total"] == cost_usd("mistral-small-latest", 1000, 200)


def test_unknown_model_sends_no_cost(sent):
    got = sent("mystery-model", 1000, 200)
    assert got["usage_details"] == {"input": 1000, "output": 200}
    assert got.get("cost_details") is None


def test_price_override_is_used(monkeypatch):
    monkeypatch.delenv("HACK_PRICES", raising=False)
    assert cost_details("mystery-model", 1_000_000, 1_000_000) is None
    monkeypatch.setenv("HACK_PRICES", '{"mystery-model": [1, 2]}')
    assert cost_details("mystery-model", 1_000_000, 1_000_000) == {
        "input": 1.0,
        "output": 2.0,
        "total": 3.0,
    }
