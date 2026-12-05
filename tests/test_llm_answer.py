"""hack.llm.answer_text: the answer of a Mistral message, without its reasoning."""

import json

from mistralai.client.models import TextChunk, ThinkChunk

from hack.llm import answer_text


def test_plain_string_is_kept():
    assert answer_text('{"summary": "ok"}') == '{"summary": "ok"}'


def test_none_is_empty():
    assert answer_text(None) == ""


def test_reasoning_chunk_is_dropped_and_the_answer_parses():
    # What mistral-large-4 returned on 2026-12-05: reasoning first, then the JSON answer.
    content = [
        ThinkChunk(thinking=[TextChunk(text="The user wants me to act as a stock agent...")]),
        TextChunk(text='{"summary": "1 transfert", "transfers": []}'),
    ]
    assert json.loads(answer_text(content)) == {"summary": "1 transfert", "transfers": []}


def test_chunks_given_as_dicts():
    content = [{"type": "thinking", "thinking": []}, {"type": "text", "text": "bonjour"}]
    assert answer_text(content) == "bonjour"
