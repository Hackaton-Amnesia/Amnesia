"""Transient Mistral errors are retried; real errors are not."""

import pytest

from hack.llm import complete_with_retry


class FakeErr(Exception):
    def __init__(self, status: int) -> None:
        super().__init__(f"API error occurred: Status {status}")
        self.status_code = status


def make(seq):
    calls = {"n": 0}

    def create(**kwargs):
        calls["n"] += 1
        item = seq.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    return create, calls


def test_retries_transient_then_succeeds(monkeypatch):
    monkeypatch.setenv("HACK_LLM_RETRY_DELAYS", "0,0,0")
    create, calls = make([FakeErr(520), FakeErr(429), "ok"])
    assert complete_with_retry(create, {}, sleep=lambda s: None) == "ok"
    assert calls["n"] == 3


def test_does_not_retry_auth_error(monkeypatch):
    monkeypatch.setenv("HACK_LLM_RETRY_DELAYS", "0,0,0")
    create, calls = make([FakeErr(401), "ok"])
    with pytest.raises(FakeErr):
        complete_with_retry(create, {}, sleep=lambda s: None)
    assert calls["n"] == 1


def test_gives_up_after_all_retries(monkeypatch):
    monkeypatch.setenv("HACK_LLM_RETRY_DELAYS", "0,0")
    create, calls = make([FakeErr(503), FakeErr(503), FakeErr(503), "ok"])
    with pytest.raises(FakeErr):
        complete_with_retry(create, {}, sleep=lambda s: None)
    assert calls["n"] == 3
