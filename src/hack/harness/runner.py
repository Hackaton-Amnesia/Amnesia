"""The agent loop: show tools to the model, run what it calls, repeat until a final answer.

Built on hack.llm.chat (Mistral call, already traced in Langfuse and logged to ClickHouse).
"""

import json
import re
import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, ValidationError

from hack.harness.pricing import cost_usd
from hack.harness.tools import Tool
from hack.tracing import langfuse

FINAL_TOOL = "final_answer"
MAX_TOOL_RESULT_CHARS = 12_000


class AgentError(RuntimeError):
    """Base class: the agent could not produce a valid answer."""


class MaxStepsExceeded(AgentError):
    pass


class BudgetExceeded(AgentError):
    pass


class InvalidOutput(AgentError):
    pass


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: str  # raw JSON text, exactly as the model wrote it


@dataclass
class LLMReply:
    content: str
    tool_calls: list[ToolCall]
    tokens_in: int = 0
    tokens_out: int = 0
    model: str = ""


# (messages, tool schemas) -> reply. Swap it in tests to run without network.
LLM = Callable[[list[dict], list[dict]], LLMReply]


@dataclass
class Step:
    kind: str  # "tool" | "final" | "retry"
    name: str
    arguments: str = ""
    result: str = ""
    error: str = ""
    duration_ms: int = 0


@dataclass
class AgentResult:
    name: str
    output: Any  # an output_model instance, or the final text when no output_model is given
    steps: list[Step] = field(default_factory=list)
    llm_calls: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    cost_usd: float | None = None  # None when the model has no known price
    duration_ms: int = 0
    model: str = ""
    messages: list[dict] = field(default_factory=list)


def mistral_llm(agent: str, run_id: str, temperature: float = 0.2, model: str | None = None) -> LLM:
    """Default LLM: Mistral through hack.llm.chat. Model = MISTRAL_LARGE_MODEL in .env."""
    from hack.config import settings
    from hack.llm import chat

    def call(messages: list[dict], tools: list[dict]) -> LLMReply:
        out = chat(
            messages,
            agent=agent,
            run_id=run_id,
            tools=tools or None,
            temperature=temperature,
            model=model,
        )
        raw = out["raw"]
        calls = [
            ToolCall(
                id=tc.id or uuid.uuid4().hex[:9],
                name=tc.function.name,
                arguments=tc.function.arguments
                if isinstance(tc.function.arguments, str)
                else json.dumps(tc.function.arguments),
            )
            for tc in (raw.choices[0].message.tool_calls or [])
        ]
        content = out["content"] if out["content"] not in (None, "null") else ""
        return LLMReply(
            content=content,
            tool_calls=calls,
            tokens_in=raw.usage.prompt_tokens or 0,
            tokens_out=raw.usage.completion_tokens or 0,
            model=raw.model or settings.mistral_model,
        )

    return call


def run_agent(
    *,
    name: str,
    run_id: str,
    system: str,
    user: str,
    tools: Sequence[Tool] = (),
    output_model: type[BaseModel] | None = None,
    max_steps: int = 8,
    max_total_tokens: int = 60_000,
    temperature: float = 0.2,
    model: str | None = None,
    llm: LLM | None = None,
) -> AgentResult:
    """Run one agent to completion.

    - tools: functions decorated with @tool. Each call is validated, run and traced.
    - output_model: the Pydantic shape of the final answer. The model must deliver it through
      the built-in `final_answer` tool; an invalid answer gets one retry, then InvalidOutput.
    - max_steps: maximum number of model calls. max_total_tokens: hard budget for this agent.
    A tool that raises does not crash the run: the error goes back to the model.
    """
    llm = llm or mistral_llm(name, run_id, temperature, model)
    by_name = {t.name: t for t in tools}
    if FINAL_TOOL in by_name:
        raise ValueError(f"'{FINAL_TOOL}' is reserved by the harness")
    schemas = [t.schema for t in tools]
    if output_model is not None:
        schemas.append(_final_schema(output_model))
        system = (
            f"{system}\n\nQuand tu as terminé, appelle l'outil `{FINAL_TOOL}` avec ta réponse. "
            "N'écris pas ta réponse finale en texte libre. N'invente aucun chiffre : chaque "
            "quantité doit venir du résultat d'un outil."
        )
    messages: list[dict] = [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
    result = AgentResult(name=name, output=None, messages=messages)
    started, retried = time.monotonic(), False

    def retry_or_fail(reason: str) -> None:
        nonlocal retried
        if retried:
            raise InvalidOutput(f"{name}: final answer still invalid after one retry: {reason}")
        retried = True
        result.steps.append(Step(kind="retry", name=FINAL_TOOL, error=reason))

    with langfuse.start_as_current_observation(
        name=name, as_type="agent", input={"system": system, "user": user}
    ) as span:
        try:
            done = False
            while not done:
                if result.llm_calls >= max_steps:
                    raise MaxStepsExceeded(f"{name}: no final answer after {max_steps} model calls")
                used = result.tokens_in + result.tokens_out
                if used > max_total_tokens:
                    raise BudgetExceeded(f"{name}: {used} tokens used, budget {max_total_tokens}")

                reply = llm(messages, schemas)
                result.llm_calls += 1
                result.tokens_in += reply.tokens_in
                result.tokens_out += reply.tokens_out
                result.model = reply.model or result.model
                messages.append(_assistant_message(reply))

                if not reply.tool_calls:
                    if output_model is None:
                        result.output, done = reply.content, True
                        continue
                    try:  # tolerated: the answer written as JSON text instead of a tool call
                        result.output = output_model.model_validate(_extract_json(reply.content))
                        result.steps.append(
                            Step(kind="final", name=FINAL_TOOL, arguments=reply.content)
                        )
                        done = True
                    except (ValueError, ValidationError) as err:
                        retry_or_fail(_short(err))
                        messages.append(
                            {
                                "role": "user",
                                "content": f"Réponse refusée : {_short(err)}\n"
                                f"Appelle l'outil `{FINAL_TOOL}` avec une réponse valide.",
                            }
                        )
                    continue

                for call in reply.tool_calls:
                    if call.name == FINAL_TOOL and output_model is not None:
                        try:
                            result.output = output_model.model_validate(
                                json.loads(call.arguments or "{}")
                            )
                            result.steps.append(
                                Step(kind="final", name=FINAL_TOOL, arguments=call.arguments)
                            )
                            content, done = "ok", True
                        except (ValueError, ValidationError) as err:
                            retry_or_fail(_short(err))
                            content = f"ERREUR : réponse finale invalide : {_short(err)}. Corrige et rappelle `{FINAL_TOOL}`."
                    else:
                        content = _run_tool(by_name, call, result)
                    messages.append(
                        {
                            "role": "tool",
                            "name": call.name,
                            "tool_call_id": call.id,
                            "content": content,
                        }
                    )
        except Exception as err:
            span.update(level="ERROR", status_message=str(err))
            raise
        finally:
            result.duration_ms = int((time.monotonic() - started) * 1000)
            result.cost_usd = cost_usd(result.model, result.tokens_in, result.tokens_out)
            span.update(
                metadata={
                    "run_id": run_id,
                    "llm_calls": result.llm_calls,
                    "tokens_in": result.tokens_in,
                    "tokens_out": result.tokens_out,
                    "cost_usd": result.cost_usd,
                }
            )
        span.update(
            output=result.output.model_dump(mode="json")
            if isinstance(result.output, BaseModel)
            else result.output
        )
    return result


def _run_tool(by_name: dict[str, Tool], call: ToolCall, result: AgentResult) -> str:
    """Run one tool call inside its own Langfuse span. Never raises: errors go back as text."""
    step = Step(kind="tool", name=call.name, arguments=call.arguments)
    result.steps.append(step)
    started = time.monotonic()
    with langfuse.start_as_current_observation(
        name=f"tool.{call.name}", as_type="tool", input=call.arguments
    ) as span:
        tool = by_name.get(call.name)
        try:
            if tool is None:
                raise LookupError(
                    f"outil inconnu « {call.name} ». Outils disponibles : {sorted(by_name)}"
                )
            content = json.dumps(tool.call(call.arguments), default=str, ensure_ascii=False)
            if len(content) > MAX_TOOL_RESULT_CHARS:
                content = (
                    content[:MAX_TOOL_RESULT_CHARS]
                    + f"… [tronqué, {len(content)} caractères au total]"
                )
            step.result = content
            span.update(output=content)
        except (ValidationError, json.JSONDecodeError) as err:
            step.error = f"arguments invalides : {_short(err)}"
        except Exception as err:  # noqa: BLE001 - a failing tool must not crash the run
            step.error = f"{type(err).__name__} : {err}"
        if step.error:
            content = f"ERREUR : {step.error}"
            span.update(level="ERROR", status_message=step.error, output=content)
        step.duration_ms = int((time.monotonic() - started) * 1000)
    return content


def _final_schema(output_model: type[BaseModel]) -> dict:
    params = output_model.model_json_schema()
    params.pop("title", None)
    return {
        "type": "function",
        "function": {
            "name": FINAL_TOOL,
            "description": "Donne ta réponse finale. À appeler une seule fois, quand tu as terminé.",
            "parameters": params,
        },
    }


def _assistant_message(reply: LLMReply) -> dict:
    message: dict = {"role": "assistant", "content": reply.content}
    if reply.tool_calls:
        message["tool_calls"] = [
            {"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.arguments}}
            for c in reply.tool_calls
        ]
    return message


def _extract_json(text: str) -> Any:
    """Parse JSON text, with or without a ```json fence around it."""
    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    return json.loads(fenced.group(1) if fenced else text)


def _short(err: Exception, limit: int = 600) -> str:
    text = str(err)
    return text if len(text) <= limit else text[:limit] + "…"
