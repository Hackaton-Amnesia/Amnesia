"""Évalue la chaîne de prévision sur plusieurs dates rejouées et imprime un tableau Markdown.

    uv run python scripts/eval_dates.py --dates 2016-01-24,2016-02-21 --states TX --top-n 5
    uv run python scripts/eval_dates.py --read-only   # relit seulement les lignes existantes

Pour chaque date : même appel que l'API (`real_forecast` dans `src/hack/api/ports.py`), puis
lecture de `hackathon.backtests` pour le run `{prefix}-{date}`. Aucun fichier écrit.
"""

from __future__ import annotations

import argparse
import math
from datetime import date

BASELINE = "seasonal_naive"
DEFAULT_DATES = "2016-01-24,2016-02-21,2016-03-27,2016-04-24"


def _finite(v) -> bool:
    return v is not None and math.isfinite(v)


def _mean(values: list[float]) -> float:
    vals = [v for v in values if _finite(v)]
    return sum(vals) / len(vals) if vals else float("nan")


def _sum(values: list[float]) -> float:
    return sum(v for v in values if _finite(v))


def aggregate(day: str, rows: list[dict]) -> dict:
    """Agrège les lignes de backtest d'un run (pure : lignes en entrée, ligne de tableau en sortie).

    `rows` : dicts avec `series_id`, `model_name`, `mase`, `mae`, `coverage_80`.
    """
    model = {r["series_id"]: r for r in rows if r["model_name"] != BASELINE}
    naive = {r["series_id"]: r for r in rows if r["model_name"] == BASELINE}
    mae_model = _sum([r["mae"] for r in model.values()])
    mae_naive = _sum([r["mae"] for r in naive.values()])
    gain = (1 - mae_model / mae_naive) * 100 if mae_naive > 0 else float("nan")
    worse = sum(
        1
        for sid, r in model.items()
        if sid in naive
        and _finite(r["mase"])
        and _finite(naive[sid]["mase"])
        and r["mase"] > naive[sid]["mase"]
    )
    return {
        "date": day,
        "series": len(model),
        "mase_model": _mean([r["mase"] for r in model.values()]),
        "mase_naive": _mean([r["mase"] for r in naive.values()]),
        "mae_model": mae_model,
        "mae_naive": mae_naive,
        "gain_pct": gain,
        "coverage_80": _mean([r["coverage_80"] for r in model.values()]),
        "worse_than_naive": worse,
    }


def summary(table: list[dict]) -> dict:
    """Dernière ligne : moyenne et min–max du gain sur les dates qui ont des séries."""
    gains = [t["gain_pct"] for t in table if t["series"] and _finite(t["gain_pct"])]
    return {
        "mean": _mean(gains),
        "min": min(gains) if gains else float("nan"),
        "max": max(gains) if gains else float("nan"),
        "dates": len(gains),
    }


def _f(x: float, nd: int = 3) -> str:
    return f"{x:.{nd}f}" if _finite(x) else "—"


def render(table: list[dict]) -> str:
    lines = [
        (
            "| date | séries | MASE Timestral | MASE naïf | Σ MAE Timestral | Σ MAE naïf "
            "| gain % | couverture 80 | pires que naïf |"
        ),
        "|" + "---|" * 9,
    ]
    for t in table:
        lines.append(
            f"| {t['date']} | {t['series']} | {_f(t['mase_model'])} | {_f(t['mase_naive'])} "
            f"| {_f(t['mae_model'], 1)} | {_f(t['mae_naive'], 1)} | {_f(t['gain_pct'], 1)} "
            f"| {_f(t['coverage_80'], 2)} | {t['worse_than_naive']} |"
        )
    s = summary(table)
    lines.append(
        f"| **moyenne ({s['dates']} dates)** | | | | | | **{_f(s['mean'], 1)}** "
        f"(min {_f(s['min'], 1)} – max {_f(s['max'], 1)}) | | |"
    )
    return "\n".join(lines)


def read_rows(run_id: str) -> list[dict]:
    from hack import db

    res = db.client().query(
        f"SELECT series_id, model_name, mase, mae, coverage_80 "
        f"FROM {db.T}.backtests WHERE run_id = {{r:String}}",
        parameters={"r": run_id},
    )
    return [dict(zip(res.column_names, r, strict=True)) for r in res.result_rows]


def run_chain(run_id: str, as_of: date, states: list[str], top_n: int) -> None:
    # Même séquence que `real_forecast` (src/hack/api/ports.py).
    from hack import data, forecast

    forecast.init_schema()
    data.build_inventory(as_of)
    forecast.run(run_id, as_of, states=states, top_n=top_n)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--dates", default=DEFAULT_DATES)
    p.add_argument("--states", default="TX")
    p.add_argument("--top-n", type=int, default=5)
    p.add_argument("--prefix", default="eval-dates")
    p.add_argument("--read-only", action="store_true")
    a = p.parse_args()
    states = [s.strip() for s in a.states.split(",") if s.strip()]
    table = []
    for d in [s.strip() for s in a.dates.split(",") if s.strip()]:
        run_id = f"{a.prefix}-{d}"
        if not a.read_only:
            try:
                run_chain(run_id, date.fromisoformat(d), states, a.top_n)
            except Exception as exc:  # noqa: BLE001 - une date en échec ne bloque pas les autres
                print(f"[{d}] échec du run : {type(exc).__name__}: {exc}", flush=True)
        table.append(aggregate(d, read_rows(run_id)))
    print(render(table))


if __name__ == "__main__":
    main()
