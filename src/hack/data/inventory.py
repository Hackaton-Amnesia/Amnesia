"""Stock simulé : M5 n'a que des ventes. Tout est marqué `synthetic` et calculé en SQL.

Règle (docs/DATA.md §2) : stock à `as_of` = ventes moyennes des `window` jours finissant à
`as_of` × un nombre de jours de couverture. La couverture est tirée par produit, magasin **et
date** avec un hachage à graine fixe (reproductible d'une exécution à l'autre, différent d'un
`as_of` à l'autre), dans l'une des tranches de `COVER_BANDS` : une minorité de ruptures, une
majorité de stocks sains, quelques excédents nets.
"""

from datetime import UTC, date, datetime, timedelta

from hack import db
from hack.tracing import langfuse, observe

# (part des séries en %, couverture minimale, couverture maximale), bornes incluses, en jours.
# L'horizon court est de 28 jours : en dessous, c'est une rupture à venir.
COVER_BANDS: tuple[tuple[int, int, int], ...] = (
    (15, 3, 21),  # rupture avant la fin des 28 jours
    (65, 28, 42),  # stock sain : couvre l'horizon, de peu ; c'est la prévision qui tranche
    (20, 56, 90),  # excédent net : 2 à 3 fois l'horizon, de quoi alimenter un transfert
)


def day_bounds(as_of: date, days: int) -> tuple:
    """[début, fin) en DateTime64 pour les `days` jours qui finissent à `as_of` inclus."""
    end = datetime(as_of.year, as_of.month, as_of.day, tzinfo=UTC) + timedelta(days=1)
    return end - timedelta(days=days), end


def cover_sql(bands: tuple[tuple[int, int, int], ...] = COVER_BANDS, h: str = "h") -> str:
    """Expression SQL des jours de couverture, à partir d'un hachage UInt64 nommé `h`.

    `h % 100` choisit la tranche, `intDiv(h, 100)` la position dans la tranche.
    """
    if any(share <= 0 for share, _, _ in bands) or sum(share for share, _, _ in bands) != 100:
        raise ValueError("les parts des tranches sont positives et font 100")
    if any(not 0 < lo <= hi <= 255 for _, lo, hi in bands):
        raise ValueError("il faut 0 < min <= max <= 255 dans chaque tranche")
    draws = [f"{lo} + intDiv({h}, 100) % {hi - lo + 1}" for _, lo, hi in bands]
    if len(draws) == 1:
        return f"toUInt8({draws[0]})"
    conds, upto = [], 0
    for (share, _, _), draw in zip(bands[:-1], draws[:-1], strict=True):
        upto += share
        conds.append(f"{h} % 100 < {upto}, {draw}")
    return f"toUInt8(multiIf({', '.join(conds)}, {draws[-1]}))"


def window_sales_sql(lo: str = "lo", hi: str = "hi") -> str:
    """Sous-requête : ventes M5 entre deux paramètres DateTime64, une ligne par série et par jour.

    `raw_series` est un ReplacingMergeTree : tant que ClickHouse n'a pas fusionné, une ligne
    rechargée existe en double. On garde la plus récente, sinon une somme compterait deux fois.
    """
    return f"""
        SELECT series_id, ts, argMax(value, ingested_at) AS value
        FROM {db.T}.raw_series
        WHERE source = 'm5'
          AND ts >= {{{lo}:DateTime64(3, 'UTC')}} AND ts < {{{hi}:DateTime64(3, 'UTC')}}
        GROUP BY series_id, ts"""


def _stock_rows(as_of: date) -> int:
    return int(
        db.client()
        .query(
            f"SELECT count() FROM {db.T}.inventory FINAL WHERE as_of = {{as_of:Date}}",
            parameters={"as_of": as_of},
        )
        .result_rows[0][0]
    )


@observe(name="data.build_inventory")
def build_inventory(
    as_of: date,
    *,
    force: bool = False,
    seed: int = 42,
    bands: tuple[tuple[int, int, int], ...] = COVER_BANDS,
    window: int = 28,
) -> int:
    """Stock simulé de chaque produit × magasin à `as_of`. Renvoie le nombre de lignes.

    Si un stock existe déjà pour `as_of`, il est gardé tel quel (rien n'est écrit) : la chaîne
    peut donc appeler cette fonction au début de chaque exécution, quelle que soit la date.
    `force=True` le reconstruit : le nouveau stock est écrit d'abord, l'ancien effacé ensuite,
    pour qu'un échec en route ne laisse jamais la date sans stock.
    """
    cover = cover_sql(bands)
    if window <= 0:
        raise ValueError("window doit être positif")
    existing = _stock_rows(as_of)
    if existing and not force:
        langfuse.update_current_span(
            output={"as_of": str(as_of), "rows": existing, "skipped": True}
        )
        return existing

    lo, hi = day_bounds(as_of, window)
    c = db.client()
    # Une seule heure (celle du serveur) pour tout le lot : elle départage ancien et nouveau.
    built_at = c.query("SELECT toString(now64(3, 'UTC'))").result_rows[0][0]
    params = {
        "as_of": as_of,
        "lo": lo,
        "hi": hi,
        "seed": seed,
        "window": window,
        "built_at": built_at,
    }
    # on_hand : multiplier avant de diviser, pour qu'un multiple exact de la fenêtre reste entier
    # (29 / 28 * 28 vaut 29,000000000000004 en flottant, et ceil en ferait 30).
    c.command(
        f"""
        INSERT INTO {db.T}.inventory
            (store_id, item_id, as_of, on_hand, cover_days, source, created_at)
        SELECT
            m.store_id,
            m.item_id,
            {{as_of:Date}},
            ceil(s.units * s.cover / {{window:UInt32}}) AS on_hand,
            s.cover,
            'synthetic',
            toDateTime64({{built_at:String}}, 3, 'UTC')
        FROM (
            SELECT series_id, units, {cover} AS cover
            FROM (
                SELECT
                    series_id,
                    sum(value) AS units,
                    cityHash64(series_id, {{as_of:Date}}, {{seed:UInt64}}) AS h
                FROM ({window_sales_sql()})
                GROUP BY series_id
            )
        ) AS s
        INNER JOIN (SELECT * FROM {db.T}.series_meta FINAL WHERE level = 'item') AS m
            ON m.series_id = s.series_id
        """,
        parameters=params,
    )
    if existing:
        c.command(
            f"ALTER TABLE {db.T}.inventory DELETE WHERE as_of = {{as_of:Date}} "
            f"AND created_at < toDateTime64({{built_at:String}}, 3, 'UTC')",
            parameters=params,
            settings={"mutations_sync": 2},
        )
    n = _stock_rows(as_of)
    langfuse.update_current_span(
        output={"as_of": str(as_of), "rows": n, "seed": seed, "bands": list(bands)}
    )
    return n
