"""Cost of a model call, in USD.

Prices are USD per million tokens (input, output), from the official Mistral price page
(docs.mistral.ai/inference/pricing, read on 2026-12-05): Mistral Large 4 0.70 / 2.10,
Mistral Small 4 0.15 / 0.60. Cached input (0.07) is not counted: slight overestimate.
To confirm on the Mistral console (Usage / Billing) before quoting a cost to the jury.
Override without touching code: HACK_PRICES='{"mistral-large-4": [0.70, 2.10]}'.
"""

import json
import os
from collections.abc import Mapping
from typing import Any

DEFAULT_PRICES: dict[str, tuple[float, float]] = {
    "mistral-large-4": (0.70, 2.10),
    # Repli par préfixe : un identifiant daté (`mistral-large-2611`, `mistral-large-latest`)
    # trouve quand même un prix au lieu d'un 0 silencieux.
    "mistral-large": (0.70, 2.10),
    "mistral-small": (0.15, 0.60),
}


def prices() -> dict[str, tuple[float, float]]:
    override = json.loads(os.getenv("HACK_PRICES", "") or "{}")
    return {**DEFAULT_PRICES, **{k: (float(v[0]), float(v[1])) for k, v in override.items()}}


def _price(model: str) -> tuple[float, float] | None:
    """Prix du préfixe connu le plus long, None si aucun préfixe ne correspond."""
    table = prices()
    match = max((k for k in table if model.startswith(k)), key=len, default=None)
    return None if match is None else table[match]


def cost_usd(model: str, tokens_in: int, tokens_out: int) -> float | None:
    """None when the model has no known price: better no figure than an invented one."""
    price = _price(model)
    if price is None:
        return None
    price_in, price_out = price
    return round((tokens_in * price_in + tokens_out * price_out) / 1_000_000, 6)


def cost_details(model: str, tokens_in: int, tokens_out: int) -> dict[str, float] | None:
    """Détail entrée / sortie / total en USD, au format `cost_details` de Langfuse.

    None quand le modèle n'a pas de prix connu. Le total est celui de `cost_usd` : Langfuse
    affiche le même chiffre que l'application.
    """
    price = _price(model)
    total = cost_usd(model, tokens_in, tokens_out)
    if price is None or total is None:
        return None
    price_in, price_out = price
    return {
        "input": round(tokens_in * price_in / 1_000_000, 9),
        "output": round(tokens_out * price_out / 1_000_000, 9),
        "total": total,
    }


def cost_breakdown(model: str, usage: Any) -> dict[str, float] | None:
    """`cost_details` à partir d'un usage Mistral (objet `prompt_tokens`/`completion_tokens`)
    ou d'un dict Langfuse (`input`/`output`). None si le modèle n'a pas de prix connu."""
    if isinstance(usage, Mapping):
        tin = usage.get("input", usage.get("prompt_tokens", 0))
        tout = usage.get("output", usage.get("completion_tokens", 0))
    else:
        tin = getattr(usage, "prompt_tokens", 0)
        tout = getattr(usage, "completion_tokens", 0)
    return cost_details(model, int(tin or 0), int(tout or 0))
