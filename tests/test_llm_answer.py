"""`answer_text`: only the model's text is the answer, never its thinking. No network."""

import os

os.environ["LANGFUSE_TRACING_ENABLED"] = "false"

from types import SimpleNamespace

from hack.llm import answer_text


def test_plain_string_and_none():
    assert answer_text("bonjour") == "bonjour"
    assert answer_text(None) == ""


def test_thinking_chunks_are_dropped():
    thinking = SimpleNamespace(
        type="thinking", thinking=[SimpleNamespace(type="text", text="je réfléchis")]
    )
    chunks = [
        thinking,
        SimpleNamespace(type="text", text='{"summary": "ok", '),
        SimpleNamespace(type="text", text='"transfers": []}'),
    ]
    assert answer_text(chunks) == '{"summary": "ok", "transfers": []}'
    assert (
        answer_text([{"type": "thinking", "thinking": []}, {"type": "text", "text": "réponse"}])
        == "réponse"
    )
