"""Stock simulé : M5 n'a que des ventes. Tout est marqué `synthetic` et calculé en SQL.

Règle (docs/DATA.md §2) : stock à `as_of` = ventes moyennes des `window` jours finissant à
`as_of` × un nombre de jours de couverture entre `min_days` et `max_days`, tiré par produit et
magasin avec un hachage graine fixe (reproductible d'une exécution à l'autre). Une couverture
plus courte que l'horizon donne une rupture à venir, une longue un excédent.
"""

from datetime import UTC, date, datetime, timedelta

from hack import db
from hack.tracing import langfuse, observe


def day_bounds(as_of: date, days: int) -> tuple:
    """[début, fin) en DateTime64 pour les `days` jours qui finissent à `as_of` inclus."""
    end = datetime(as_of.year, as_of.month, as_of.day, tzinfo=UTC) + timedelta(days=1)
    return end - timedelta(days=days), end


@observe(name="data.build_inventory")
def build_inventory(
    as_of: date,
    *,
    seed: int = 42,
    min_days: int = 3,
    max_days: int = 45,
    window: int = 28,
) -> int:
    """Écrit le stock simulé de chaque produit × magasin à `as_of`. Renvoie le nombre de lignes."""
    if not 0 < min_days <= max_days <= 255:
        raise ValueError("il faut 0 < min_days <= max_days <= 255")
    lo, hi = day_bounds(as_of, window)
    params = {"as_of": as_of, "lo": lo, "hi": hi, "seed": seed, "window": window}
    c = db.client()
    c.command(
        f"ALTER TABLE {db.T}.inventory DELETE WHERE as_of = {{as_of:Date}}",
        parameters=params,
        settings={"mutations_sync": 2},
    )
    c.command(
        f"""
        INSERT INTO {db.T}.inventory (store_id, item_id, as_of, on_hand, cover_days, source)
        SELECT
            m.store_id,
            m.item_id,
            {{as_of:Date}},
            ceil(s.units / {{window:UInt32}} * cover) AS on_hand,
            cover,
            'synthetic'
        FROM (
            SELECT
                series_id,
                sum(value) AS units,
                toUInt8({min_days} + cityHash64(series_id, {{seed:UInt64}}) % {max_days - min_days + 1})
                    AS cover
            FROM {db.T}.raw_series
            WHERE source = 'm5'
              AND ts >= {{lo:DateTime64(3, 'UTC')}} AND ts < {{hi:DateTime64(3, 'UTC')}}
            GROUP BY series_id
        ) AS s
        INNER JOIN (SELECT * FROM {db.T}.series_meta FINAL WHERE level = 'item') AS m
            ON m.series_id = s.series_id
        """,
        parameters=params,
    )
    n = int(
        c.query(
            f"SELECT count() FROM {db.T}.inventory FINAL WHERE as_of = {{as_of:Date}}",
            parameters=params,
        ).result_rows[0][0]
    )
    langfuse.update_current_span(output={"as_of": str(as_of), "rows": n, "seed": seed})
    return n
