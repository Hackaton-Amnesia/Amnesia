"""AGENTS.md section 4: every call to a model is traced in Langfuse.

Mistral is reached only through hack.llm.chat; Timestral only inside the hack.forecast package,
whose entry points are Langfuse observations. This test fails as soon as another file calls a
model directly, where no trace would be written.
"""

import re
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src" / "hack"
LLM = SRC / "llm.py"
FORECAST = SRC / "forecast"
MISTRAL = r"\.chat\.(complete|stream)(_async)?\(|\.(fim|embeddings|agents)\.(complete|create|stream)\(|\bMistral\("
TIMESTRAL = r"\bTimestralForecaster\b|\bfrom timestral\b|\bimport timestral\b"


def _files():
    return [p for p in SRC.rglob("*.py") if "__pycache__" not in p.parts]


def test_mistral_is_called_from_hack_llm_only():
    offenders = [
        str(p.relative_to(SRC)) for p in _files() if p != LLM and re.search(MISTRAL, p.read_text())
    ]
    assert not offenders, f"appel Mistral hors de hack/llm.py (non tracé) : {offenders}"


def test_timestral_is_used_inside_hack_forecast_only():
    offenders = [
        str(p.relative_to(SRC))
        for p in _files()
        if FORECAST not in p.parents and re.search(TIMESTRAL, p.read_text())
    ]
    assert not offenders, f"Timestral utilisé hors de hack/forecast/ (non tracé) : {offenders}"


# The only functions allowed to call the Timestral model, one per file. Each is a Langfuse
# observation, so each model call has its own span.
ENTRY = {"model.py": "forecast_series", "batch.py": "forecast_batch", "stock.py": "_predict_batch"}
MODEL_CALL = r'getattr\(model, "forecast"|\)\.forecast\('


def _observed(path: Path, fn: str) -> bool:
    lines = path.read_text().splitlines()
    i = next(i for i, line in enumerate(lines) if line.startswith(f"def {fn}("))
    return any(line.startswith("@observe(") for line in lines[max(0, i - 3) : i])


def _enclosing_function(lines: list[str], at: int) -> str:
    """Name of the top-level function that contains line `at` ("" at module level)."""
    for line in reversed(lines[:at]):
        if line.startswith("def "):
            return line[4 : line.index("(")]
    return ""


def test_the_model_entry_points_are_langfuse_observations():
    assert _observed(LLM, "chat"), "hack.llm.chat n'est plus décoré @observe"
    for name, fn in ENTRY.items():
        assert _observed(FORECAST / name, fn), (
            f"hack/forecast/{name} : {fn} n'est plus décoré @observe"
        )


def test_timestral_is_called_inside_the_entry_points_only():
    """Inside hack/forecast too, a model call outside an observed function leaves no span."""
    offenders = []
    for path in FORECAST.glob("*.py"):
        lines = path.read_text().splitlines()
        for i, line in enumerate(lines):
            if re.search(MODEL_CALL, line) and _enclosing_function(lines, i) != ENTRY.get(
                path.name
            ):
                offenders.append(f"{path.name}:{i + 1}")
    assert not offenders, (
        f"appel Timestral hors d'une fonction @observe (pas de span) : {offenders}"
    )


def test_the_tests_send_nothing_to_langfuse():
    """Le projet Langfuse est celui que le jury ouvre : les tests n'y écrivent pas.

    Le client est unique par processus. S'il est créé actif avant `tests/conftest.py` (par un
    fichier que pytest ramasse hors de `tests/`), tous les tests tracent pour de bon.
    """
    from hack.tracing import langfuse

    assert langfuse._tracing_enabled is False, (
        "client Langfuse actif pendant les tests : quelque chose importe hack.tracing avant "
        "tests/conftest.py (voir [tool.pytest.ini_options] dans pyproject.toml)"
    )
