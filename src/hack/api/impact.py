"""Impact d'une exécution et ratés du backtest, calculés sans appel au modèle.

- `compute_impact` : ce que les actions approuvées couvrent parmi les ruptures prévues, en
  unités et, quand le prix est connu, en dollars. Fonctions pures sur un `Run`.
- `misses_from_rows` : les séries où Timestral fait pire que la référence saisonnière naïve.
- `ClickHousePrices` : le dernier prix connu par (magasin, produit), lu dans
  `m5_prices` (fichier de prix Kaggle M5), en une requête, mis en cache par exécution.

Aucun prix n'est inventé : sans prix, `revenue_protected_usd` vaut None.
"""

import logging
import math
import time
from collections.abc import Callable, Iterable

from hack.api.models import Action, BacktestMisses, Impact, Run, SeriesMiss

log = logging.getLogger("hack.api")

APPROVED = {"approved", "executed_sandbox"}
# (run_id, [(store_id, item_id), ...]) -> {(store_id, item_id): price}, ou None si indisponible
PriceLookup = Callable[[str, list[tuple[str, str]]], dict[tuple[str, str], float] | None]


def target(action: Action) -> tuple[str, str] | None:
    """Le (magasin, produit) qu'une action alimente : destination d'un transfert, magasin d'une commande."""
    store = action.to_store if action.kind == "transfer" else action.store_id
    if action.kind == "briefing" or not store:
        return None
    return store, action.item_id


def _coverage(action: Action) -> str:
    """Une action approuvée à 0 unité (transfert plafonné à rien) ne couvre aucune rupture."""
    if action.status in APPROVED:
        return "approved" if (action.qty_decided or 0) > 0 else "approved_empty"
    return action.status


def compute_impact(run: Run, prices: PriceLookup | None = None) -> Impact:
    flows = [a for a in run.actions if a.kind in ("transfer", "order")]
    by_target: dict[tuple[str, str], set[str]] = {}
    for a in flows:
        key = target(a)
        if key:
            by_target.setdefault(key, set()).add(_coverage(a))

    counts = {"approved": 0, "pending": 0, "rejected": 0, "none": 0}
    for alert in run.alerts:
        seen = by_target.get((alert.store_id, alert.item_id), set())
        # une rupture compte une seule fois, au meilleur état de ses actions
        status = next((s for s in ("approved", "pending", "rejected") if s in seen), "none")
        counts[status] += 1

    approved = [a for a in flows if a.status in APPROVED]
    secured: dict[tuple[str, str], float] = {}
    for a in approved:
        key = target(a)
        if key:
            secured[key] = secured.get(key, 0.0) + float(a.qty_decided or 0.0)
    units_secured = sum(secured.values())

    revenue, prices_known = None, False
    wanted = sorted(k for k, q in secured.items() if q > 0)
    if prices is not None and wanted:
        found = prices(run.run_id, wanted)
        if found and all(k in found for k in wanted):
            revenue = round(sum(secured[k] * found[k] for k in wanted), 2)
            prices_known = True

    impact = Impact(
        needs_total=len(run.alerts),
        needs_covered=counts["approved"],
        needs_pending=counts["pending"],
        needs_rejected=counts["rejected"],
        needs_uncovered=counts["none"],
        units_secured=round(units_secured, 2),
        units_at_stake_median=round(sum(a.qty_median for a in flows), 2),
        units_at_stake_q90=round(sum(max(a.qty_q90, a.qty_median) for a in flows), 2),
        revenue_protected_usd=revenue,
        prices_known=prices_known,
    )
    impact.summary = summary(impact)
    return impact


def _fr(n: float) -> str:
    """3912 -> « 3 912 » (espace insécable)."""
    return f"{round(n):,}".replace(",", " ")


def summary(impact: Impact) -> str:
    if impact.needs_total == 0:
        return "Aucune rupture prévue dans cette exécution."
    text = (
        f"{impact.needs_covered} rupture{'s' if impact.needs_covered > 1 else ''} sur "
        f"{impact.needs_total} couverte{'s' if impact.needs_covered > 1 else ''} par une action "
        f"approuvée : {_fr(impact.units_secured)} unités sécurisées"
    )
    if impact.revenue_protected_usd is not None:
        rounded = round(impact.revenue_protected_usd, -2) or impact.revenue_protected_usd
        text += f", environ {_fr(rounded)} $ de ventes protégées"
    return text + "."


# ---------- ratés du backtest ----------


def misses_from_rows(rows: Iterable[tuple[str, float, float]], top: int = 5) -> BacktestMisses:
    """rows : (series_id, MASE Timestral, MASE naïf saisonnier) par série."""
    pairs = [
        (s, float(m), float(n))
        for s, m, n in rows
        if m is not None and n is not None and math.isfinite(m) and math.isfinite(n)
    ]
    worse = sorted((p for p in pairs if p[1] > p[2]), key=lambda p: p[1] - p[2], reverse=True)
    return BacktestMisses(
        n_worse_than_naive=len(worse),
        share_worse_than_naive=round(len(worse) / len(pairs), 4) if pairs else None,
        worst=[
            SeriesMiss(series_id=s, mase=round(m, 4), naive_mase=round(n, 4))
            for s, m, n in worse[:top]
        ],
    )


# ---------- prix (ClickHouse) ----------


class ClickHousePrices:
    """Dernier prix connu par (magasin, produit), une requête, mis en cache par exécution."""

    RETRY_SECONDS = 60.0

    def __init__(self) -> None:
        self._cache: dict[tuple[str, tuple], tuple[float, dict | None]] = {}

    def __call__(
        self, run_id: str, pairs: list[tuple[str, str]]
    ) -> dict[tuple[str, str], float] | None:
        key = (run_id, tuple(pairs))
        at, cached = self._cache.get(key, (0.0, None))
        if key in self._cache and (
            cached is not None or time.monotonic() - at < self.RETRY_SECONDS
        ):
            return cached
        try:
            found = self._query(pairs)
        except Exception as err:  # noqa: BLE001 - un prix manquant ne doit pas casser la page
            log.warning("prix indisponibles pour le run %s : %s", run_id, err)
            found = None
        self._cache[key] = (time.monotonic(), found)
        return found

    @staticmethod
    def _query(pairs: list[tuple[str, str]]) -> dict[tuple[str, str], float]:
        from hack import db

        rows = (
            db.client()
            .query(
                f"SELECT store_id, item_id, argMax(sell_price, wm_yr_wk) FROM {db.T}.m5_prices "
                f"WHERE store_id IN {{s:Array(String)}} AND item_id IN {{i:Array(String)}} "
                f"GROUP BY store_id, item_id",
                parameters={
                    "s": sorted({p[0] for p in pairs}),
                    "i": sorted({p[1] for p in pairs}),
                },
            )
            .result_rows
        )
        wanted = set(pairs)
        return {(s, i): float(p) for s, i, p in rows if (s, i) in wanted and p is not None}


clickhouse_prices = ClickHousePrices()
