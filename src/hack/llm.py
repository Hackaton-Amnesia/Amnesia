"""Mistral Large 4 calls, traced in Langfuse and logged to ClickHouse."""

from functools import lru_cache

from mistralai.client import Mistral

from hack import db
from hack.config import settings
from hack.harness import steering
from hack.harness.pricing import cost_details
from hack.tracing import langfuse, observe, trace_id


@lru_cache(maxsize=1)
def client() -> Mistral:
    if not settings.mistral_api_key:
        raise RuntimeError("MISTRAL_API_KEY missing in .env")
    return Mistral(api_key=settings.mistral_api_key)


def answer_text(content: object) -> str:
    """The model's answer as plain text.

    Mistral Large 4 reasons before it answers and returns a list of chunks: its thinking, then
    its text. Only the text is the answer. The thinking must never reach a JSON parser or a
    user's screen.
    """
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    parts = []
    for chunk in content:
        kind = chunk.get("type") if isinstance(chunk, dict) else getattr(chunk, "type", None)
        if kind == "text":
            text = chunk.get("text") if isinstance(chunk, dict) else getattr(chunk, "text", "")
            parts.append(text or "")
    return "".join(parts)


@observe(name="mistral.chat", as_type="generation")
def chat(
    messages: list[dict],
    *,
    agent: str,
    run_id: str,
    json_mode: bool = False,
    tools: list[dict] | None = None,
    temperature: float = 0.2,
    model: str | None = None,
) -> dict:
    """Return {"content": str, "tool_calls": list, "raw": response}.

    `model` overrides MISTRAL_LARGE_MODEL for this call (a cheaper model for a side task).
    """
    steered = steering.apply(messages, agent=agent, run_id=run_id)  # human instructions, if any
    kwargs: dict = {
        "model": model or settings.mistral_model,
        "messages": messages,
        "temperature": temperature,
    }
    if json_mode:
        kwargs["response_format"] = {"type": "json_object"}
    if tools:
        kwargs["tools"] = tools
    resp = client().chat.complete(**kwargs)
    msg = resp.choices[0].message
    content = answer_text(msg.content)
    tool_calls = [
        {"name": tc.function.name, "arguments": tc.function.arguments}
        for tc in (msg.tool_calls or [])
    ]
    usage = resp.usage
    langfuse.update_current_generation(
        model=resp.model or settings.mistral_model,
        input=messages,
        output={"content": content, "tool_calls": tool_calls} if tool_calls else content,
        model_parameters={"temperature": temperature},
        usage_details={"input": usage.prompt_tokens or 0, "output": usage.completion_tokens or 0},
        # Coût en USD, seulement si le prix du modèle est connu (sinon None : aucun coût envoyé).
        cost_details=cost_details(
            resp.model or settings.mistral_model,
            usage.prompt_tokens or 0,
            usage.completion_tokens or 0,
        ),
        metadata={"agent": agent, "run_id": run_id, **({"steering": steered} if steered else {})},
    )
    db.log_agent_output(
        run_id=run_id,
        agent=agent,
        model=resp.model or settings.mistral_model,
        input=messages,
        output={"content": content, "tool_calls": tool_calls},
        input_tokens=usage.prompt_tokens or 0,
        output_tokens=usage.completion_tokens or 0,
        trace_id=trace_id(),
    )
    return {"content": content, "tool_calls": tool_calls, "raw": resp}
