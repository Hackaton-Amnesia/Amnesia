"""Langfuse client. Rule 3: every agent run leaves a trace."""

from langfuse import get_client, observe, propagate_attributes

import hack.config  # noqa: F401  (loads .env so LANGFUSE_* vars are set)

langfuse = get_client()


def trace_id() -> str:
    return langfuse.get_current_trace_id() or ""


__all__ = ["langfuse", "observe", "propagate_attributes", "trace_id"]
