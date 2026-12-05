"""Turn a plain Python function into a tool Mistral can call."""

import inspect
import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, create_model


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    fn: Callable[..., Any]
    args_model: type[BaseModel]

    @property
    def schema(self) -> dict:
        """The tool as Mistral's chat API expects it."""
        params = self.args_model.model_json_schema()
        params.pop("title", None)
        return {
            "type": "function",
            "function": {"name": self.name, "description": self.description, "parameters": params},
        }

    def call(self, arguments: str | dict | None) -> Any:
        """Validate the model's arguments, then run the function.

        Raises pydantic.ValidationError or json.JSONDecodeError on bad arguments.
        """
        raw = (
            json.loads(arguments) if isinstance(arguments, str) and arguments.strip() else arguments
        )
        args = self.args_model.model_validate(raw or {})
        return self.fn(**{k: getattr(args, k) for k in type(args).model_fields})

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self.fn(*args, **kwargs)  # still usable as a normal function


def tool(
    fn: Callable[..., Any] | None = None, *, name: str | None = None, description: str | None = None
) -> Any:
    """Decorator. The signature gives the argument schema, the docstring gives the description.

    @tool
    def get_signals(state: str, kind: str = "need") -> list[dict]:
        '''Need or surplus signals for the stores of one state.'''
    """

    def build(f: Callable[..., Any]) -> Tool:
        fields: dict[str, Any] = {}
        for pname, p in inspect.signature(f).parameters.items():
            if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
                raise TypeError(f"tool {f.__name__}: *args and **kwargs are not supported")
            annotation = Any if p.annotation is p.empty else p.annotation
            fields[pname] = (annotation, ... if p.default is p.empty else p.default)
        tool_name = name or f.__name__
        doc = description or inspect.getdoc(f)
        if not doc:
            raise ValueError(f"tool {tool_name}: a docstring is required, the model reads it")
        model = create_model(f"{tool_name}_args", __config__=ConfigDict(extra="forbid"), **fields)
        return Tool(name=tool_name, description=doc, fn=f, args_model=model)

    return build(fn) if fn is not None else build
