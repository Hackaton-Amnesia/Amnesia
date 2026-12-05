"""Fake hack.llm.chat: same signature and return shape, fixed JSON, no network."""

import json
import threading
import time
from pathlib import Path

RESPONSES = json.loads((Path(__file__).parent / "llm_responses.json").read_text())


def _text(key: str) -> str:
    r = RESPONSES[key]
    return r if isinstance(r, str) else json.dumps(r, ensure_ascii=False)


class FakeChat:
    """script: agent name -> list of response keys, consumed in order (last one repeats)."""

    def __init__(self, script: dict[str, list[str]], delay: float = 0.0):
        self.script = {k: list(v) for k, v in script.items()}
        self.delay = delay
        self.calls: list[dict] = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def __call__(self, messages, *, agent, run_id, json_mode=False, tools=None, temperature=0.2):
        with self._lock:
            self.calls.append({"agent": agent, "run_id": run_id, "messages": messages})
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            keys = self.script[agent]
            key = keys.pop(0) if len(keys) > 1 else keys[0]
        time.sleep(self.delay)
        with self._lock:
            self.active -= 1
        return {"content": _text(key), "tool_calls": [], "raw": None}

    def calls_for(self, agent: str) -> list[dict]:
        return [c for c in self.calls if c["agent"] == agent]
