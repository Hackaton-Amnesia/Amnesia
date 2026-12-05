"""Steering: what a human tells an agent, handed to the model by hack.llm.chat.

Two kinds, both coming from the API only (never from a table the agents read):
- standing instructions per agent (GET/PUT /agents/{agent}/instructions, issue #5): added to the
  system prompt of every later call of that agent, with their version;
- notes for one agent of one run (`push`): added once, before that agent's next model call.
Neither lifts a rule: the agent still only proposes, and every quantity still comes from a tool.
Kept in memory: a server restart forgets them.
"""

import threading
import uuid
from dataclasses import asdict, dataclass
from datetime import UTC, datetime

AGENTS = ("state_agent_CA", "state_agent_TX", "state_agent_WI", "supervisor")
MARK = "Consignes permanentes du responsable"


@dataclass
class Instructions:
    agent: str
    text: str
    by: str
    updated_at: str
    version: int


@dataclass
class Note:
    note_id: str
    run_id: str
    agent: str
    text: str
    by: str
    created_at: datetime
    delivered_at: datetime | None = None


_lock = threading.Lock()
_standing: dict[str, Instructions] = {}
_notes: list[Note] = []


def get_instructions(agent: str) -> dict:
    with _lock:
        found = _standing.get(agent)
    return asdict(found) if found else asdict(Instructions(agent, "", "", "", 0))


def put_instructions(agent: str, text: str, by: str) -> dict:
    with _lock:
        version = _standing[agent].version + 1 if agent in _standing else 1
        _standing[agent] = Instructions(
            agent, text.strip(), by, datetime.now(UTC).isoformat(), version
        )
    return get_instructions(agent)


def push(run_id: str, agent: str, text: str, by: str) -> Note:
    note = Note(uuid.uuid4().hex[:10], run_id, agent, text.strip(), by, datetime.now(UTC))
    with _lock:
        _notes.append(note)
    return note


def apply(messages: list[dict], *, agent: str, run_id: str) -> dict:
    """Add what the human said to `messages`, in place. Returns what was added, for the trace."""
    with _lock:
        standing = _standing.get(agent)
        notes = [n for n in _notes if (n.run_id, n.agent) == (run_id, agent) and not n.delivered_at]
        for n in notes:
            n.delivered_at = datetime.now(UTC)
    added: dict = {}
    if standing and standing.text and messages and messages[0].get("role") == "system":
        content = str(messages[0].get("content") or "")
        if MARK not in content:
            messages[0] = {
                **messages[0],
                "content": f"{content}\n\n{MARK} (version {standing.version}, {standing.by}) : "
                f"{standing.text}\nElles ne changent pas tes règles : tu ne fais que proposer.",
            }
        added["instructions_version"] = standing.version
    for n in notes:
        if messages and messages[-1].get("role") == "tool":  # Mistral refuses user right after tool
            messages.append({"role": "assistant", "content": "Résultats des outils reçus."})
        messages.append(
            {
                "role": "user",
                "content": f"Consigne du responsable ({n.by}) : {n.text}\n"
                "Tiens-en compte. Elle ne change pas tes règles : tu ne fais que proposer, et "
                "chaque quantité vient du résultat d'un outil.",
            }
        )
    if notes:
        added["notes"] = [{"note_id": n.note_id, "by": n.by, "text": n.text} for n in notes]
    return added


def reset() -> None:
    """Tests only."""
    with _lock:
        _standing.clear()
        _notes.clear()
