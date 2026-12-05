"""Fiabilité et signaux : la règle est dans le code (AGENTS.md §4), pas dans le modèle."""

import numpy as np

from hack import db

RELIABLE = "reliable"
WATCH = "watch"
UNRELIABLE = "unreliable"
_RANK = {RELIABLE: 0, WATCH: 1, UNRELIABLE: 2}

NEXT_DAY_STEPS = 1
NEXT_WEEK_STEPS = 7
DAILY_HORIZON = 28
WEEKLY_STEPS = 13
WEEKLY_HORIZON_DAYS = 91
SEASON_DAYS = 7
# Fenêtres vives après as_of. 1 j et 7 j sont des préfixes du mois, stockés à part.
LIVE_DAILY_PREFIXES = (NEXT_DAY_STEPS, NEXT_WEEK_STEPS)


def reliability_label(mase: float, coverage: float) -> str:
    """`reliable` si MASE < 1 et couverture q10–q90 dans [70 %, 90 %] ; `watch` si une seule."""
    mase_ok = np.isfinite(mase) and mase < 1
    cov_ok = np.isfinite(coverage) and 0.70 <= coverage <= 0.90
    if mase_ok and cov_ok:
        return RELIABLE
    if mase_ok or cov_ok:
        return WATCH
    return UNRELIABLE


def worst(labels: list[str]) -> str:
    if not labels:
        return UNRELIABLE
    return max(labels, key=lambda label: _RANK.get(label, _RANK[UNRELIABLE]))


def signal_kind(gap_median: float) -> str:
    """gap = stock − demande. Négatif = besoin, positif = excédent."""
    if gap_median < 0:
        return "need"
    if gap_median > 0:
        return "surplus"
    return "ok"


def days_to_stockout(on_hand: float, daily_median: np.ndarray) -> int | None:
    """Premier jour où la demande médiane cumulée dépasse le stock. None si ça n'arrive pas."""
    if len(daily_median) == 0:
        return None
    if on_hand <= 0:
        return 0
    crossed = np.flatnonzero(np.cumsum(np.maximum(daily_median, 0.0)) > on_hand)
    if len(crossed) == 0:
        return None
    return int(crossed[0] + 1)


def reliability(store_id: str, cat_id: str, run_id: str) -> str:
    """Pire fiabilité des signaux 28 jours de ce magasin et de cette catégorie, pour cette exécution."""
    rows = (
        db.client()
        .query(
            f"""
        SELECT reliability FROM {db.T}.signals
        WHERE run_id = {{run_id:String}} AND store_id = {{store:String}}
          AND cat_id = {{cat:String}} AND horizon_days = {{horizon:UInt16}}
        """,
            parameters={
                "run_id": run_id,
                "store": store_id,
                "cat": cat_id,
                "horizon": DAILY_HORIZON,
            },
        )
        .result_rows
    )
    return worst([row[0] for row in rows])
