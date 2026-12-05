"""Corrections optionnelles des prévisions : repli naïf et recalibrage d'intervalle.

Fonctions pures (tableaux numpy, aucune base). Activées par variables d'environnement,
toutes deux désactivées par défaut.
"""

from __future__ import annotations

import os

import numpy as np

FALLBACK_NAME = "seasonal_naive_fallback"
TARGET_COVERAGE = 0.8
MIN_SERIES = 5


def _switch(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


def naive_fallback_enabled() -> bool:
    return _switch("HACK_NAIVE_FALLBACK")


def calibrate_enabled() -> bool:
    return _switch("HACK_CALIBRATE")


def naive_wins(model_mase: float, naive_mase: float) -> bool:
    """Vrai si le naïf saisonnier a un MASE strictement plus bas que le modèle."""
    return bool(np.isfinite(model_mase) and np.isfinite(naive_mase) and model_mase > naive_mase)


def naive_fallback(
    quantiles: np.ndarray, median: np.ndarray, history: np.ndarray, season: int = 7
) -> tuple[np.ndarray, np.ndarray]:
    """Remplace la médiane par le naïf saisonnier, décale tous les quantiles d'autant.

    quantiles : (horizon, niveaux). Renvoie (quantiles, médiane), planchers à 0, ordonnés.
    """
    q = np.asarray(quantiles, dtype=np.float64)
    med = np.asarray(median, dtype=np.float64)
    hist = np.asarray(history, dtype=np.float64)
    new_med = np.resize(hist[-season:], len(med))
    shifted = q + (new_med - med)[:, None]
    shifted = np.maximum(np.sort(shifted, axis=1), 0.0)
    return shifted, np.maximum(new_med, 0.0)


def scale_quantiles(quantiles: np.ndarray, median_index: int, k: float) -> np.ndarray:
    """Multiplie par k l'écart de chaque quantile à la médiane (médiane inchangée, plancher 0)."""
    q = np.asarray(quantiles, dtype=np.float64)
    med = q[..., median_index : median_index + 1]
    return np.maximum(med + k * (q - med), 0.0)


def coverage(actual: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> float:
    actual = np.asarray(actual, dtype=np.float64)
    return float(np.mean((actual >= lo) & (actual <= hi)))


def calibration_factor(
    actuals: list[np.ndarray],
    quantiles: list[np.ndarray],
    levels: list[float],
    target: float = TARGET_COVERAGE,
    grid: np.ndarray | None = None,
) -> float:
    """k de la grille [0,5 ; 3,0] dont la couverture q10–q90 est la plus proche de la cible.

    À égalité, le k le plus proche de 1 l'emporte (correction minimale).
    """
    grid = np.round(np.arange(0.5, 3.0 + 1e-9, 0.05), 2) if grid is None else grid
    i10, i50, i90 = levels.index(0.1), levels.index(0.5), levels.index(0.9)
    actual = np.concatenate([np.asarray(a, dtype=np.float64) for a in actuals])
    q = np.concatenate([np.asarray(x, dtype=np.float64) for x in quantiles], axis=0)
    med, lo, hi = q[:, i50], q[:, i10], q[:, i90]
    best_k, best_err = 1.0, np.inf
    for k in grid:
        cov = coverage(actual, np.maximum(med + k * (lo - med), 0.0), med + k * (hi - med))
        err = abs(cov - target)
        if err < best_err - 1e-12 or (
            abs(err - best_err) <= 1e-12 and abs(k - 1) < abs(best_k - 1)
        ):
            best_k, best_err = float(k), err
    return best_k


def calibration_by_category(
    categories: list[str],
    actuals: list[np.ndarray],
    quantiles: list[np.ndarray],
    levels: list[float],
    min_series: int = MIN_SERIES,
) -> dict[str, float]:
    """k par catégorie ; catégorie ignorée si moins de min_series séries backtestées."""
    out: dict[str, float] = {}
    for cat in sorted(set(categories)):
        idx = [i for i, c in enumerate(categories) if c == cat]
        if len(idx) < min_series:
            continue
        out[cat] = calibration_factor(
            [actuals[i] for i in idx], [quantiles[i] for i in idx], levels
        )
    return out
