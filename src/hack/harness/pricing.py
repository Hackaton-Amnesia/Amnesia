"""Cost of a model call, in USD.

Prices are USD per million tokens (input, output). They are ESTIMATES taken from public
price lists on 2026-12-05: check mistral.ai/pricing before quoting a cost to the jury.
Override without touching code: HACK_PRICES='{"mistral-large-4": [1.36, 4.18]}'.
"""

import json
import os

DEFAULT_PRICES: dict[str, tuple[float, float]] = {
    "mistral-large-4": (1.36, 4.18),
    "mistral-small": (0.15, 0.60),
}


def prices() -> dict[str, tuple[float, float]]:
    override = json.loads(os.getenv("HACK_PRICES", "") or "{}")
    return {**DEFAULT_PRICES, **{k: (float(v[0]), float(v[1])) for k, v in override.items()}}


def cost_usd(model: str, tokens_in: int, tokens_out: int) -> float | None:
    """None when the model has no known price: better no figure than an invented one."""
    table = prices()
    match = max((k for k in table if model.startswith(k)), key=len, default=None)
    if match is None:
        return None
    price_in, price_out = table[match]
    return round((tokens_in * price_in + tokens_out * price_out) / 1_000_000, 6)


def cost_details(model: str, tokens_in: int, tokens_out: int) -> dict[str, float] | None:
    """Détail entrée / sortie / total en USD, au format `cost_details` de Langfuse.

    None quand le modèle n'a pas de prix connu. Le total est celui de `cost_usd` : Langfuse
    affiche le même chiffre que l'application.
    """
    total = cost_usd(model, tokens_in, tokens_out)
    if total is None:
        return None
    table = prices()
    price_in, price_out = table[max((k for k in table if model.startswith(k)), key=len)]
    return {
        "input": round(tokens_in * price_in / 1_000_000, 9),
        "output": round(tokens_out * price_out / 1_000_000, 9),
        "total": total,
    }
