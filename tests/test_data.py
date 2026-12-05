"""Lot data : hiérarchie, vue rayon × magasin, stock simulé, select_series sans fuite du futur."""

from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from hack import db
from hack.config import ROOT, settings
from hack.data.inventory import COVER_BANDS, cover_sql, day_bounds

START = date(2016, 1, 1)
DAYS = 120
AS_OF = date(2016, 3, 31)  # 2016 est bissextile : 91 jours visibles, 29 de « futur »
SEEN = (AS_OF - START).days + 1

ITEMS = {
    "FOODS_3_090": 20.0,
    "FOODS_3_091": 5.0,
    "FOODS_1_001": 8.0,
    "HOBBIES_1_001": 2.0,
    "HOBBIES_1_002": 1.0,
    "HOUSEHOLD_1_118": 4.0,
    # Ne vend presque rien jusqu'à AS_OF, puis explose : ne doit jamais être classé en tête.
    "FOODS_3_999": 0.0,
}
STORES = ["CA_1", "CA_2", "TX_1"]


def _fake_m5() -> pd.DataFrame:
    rng = np.random.default_rng(0)
    days = pd.date_range(START, periods=DAYS, freq="D", tz="UTC")
    future = days.date > AS_OF
    frames = []
    for item, rate in ITEMS.items():
        for store in STORES:
            if item == "FOODS_3_999":
                values = np.where(future, 1000.0, 0.0)
            else:
                values = rng.poisson(rate, DAYS).astype(float)
            frames.append(
                pd.DataFrame({"series_id": f"{item}_{store}", "ts": days, "value": values})
            )
    return pd.concat(frames, ignore_index=True)


@pytest.fixture(scope="module")
def ch():
    try:
        db.client().command("SELECT 1")
    except Exception as e:  # noqa: BLE001  (toute erreur de connexion = test sauté)
        pytest.skip(f"ClickHouse injoignable : {e}")
    assert settings.ch_database != "hackathon", "les tests ne touchent jamais la vraie base"
    c = db.client()
    c.command(f"DROP DATABASE IF EXISTS {db.T}")
    c.command(f"CREATE DATABASE {db.T}")
    sql = (ROOT / "sql" / "schema.sql").read_text().replace("hackathon.", f"{db.T}.")
    lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
    for stmt in "\n".join(lines).split(";"):
        if stmt.strip() and "CREATE DATABASE" not in stmt:
            c.command(stmt)

    from hack import data

    data.init_schema()
    df = _fake_m5()
    db.insert_series(df, "m5")
    # Un agrégat d'un autre essai, avec source = 'm5' : doit être ignoré partout.
    noise = df[df.series_id == "FOODS_3_090_CA_1"].assign(series_id="m5_CA_1_FOODS_3")
    db.insert_series(noise, "m5")
    data.build_series_meta()
    yield df
    c.command(f"DROP DATABASE IF EXISTS {db.T}")


def q(sql: str, **params) -> pd.DataFrame:
    return db.client().query_df(sql.replace("{T}", db.T), parameters=params)


def test_day_bounds_include_as_of():
    lo, hi = day_bounds(date(2016, 3, 31), 28)
    assert hi.date() == date(2016, 4, 1) and (hi - lo) == timedelta(days=28)


def test_series_meta(ch):
    meta = q("SELECT * FROM {T}.series_meta FINAL")
    items = meta[meta.level == "item"]
    assert len(items) == len(ITEMS) * len(STORES)
    row = items.set_index("series_id").loc["FOODS_3_090_TX_1"]
    assert (row.item_id, row.dept_id, row.cat_id, row.store_id, row.state_id) == (
        "FOODS_3_090",
        "FOODS_3",
        "FOODS",
        "TX_1",
        "TX",
    )
    depts = meta[meta.level == "dept"]
    assert set(depts.series_id) == {
        f"{d}_{s}" for d in ("FOODS_3", "FOODS_1", "HOBBIES_1", "HOUSEHOLD_1") for s in STORES
    }


def test_series_dept_store_is_the_sum_of_items(ch):
    view = q(
        "SELECT series_id, sum(value) AS v, count() AS n FROM {T}.series_dept_store "
        "GROUP BY series_id"
    ).set_index("series_id")
    df = ch.copy()
    df["dept_store"] = df.series_id.str.replace(r"^([A-Z]+_\d)_\d+_", r"\1_", regex=True)
    expected = df.groupby("dept_store").value.sum()
    assert view.v.sort_index().to_dict() == pytest.approx(expected.sort_index().to_dict())
    assert (view.n == DAYS).all()


def test_build_inventory_is_synthetic_and_reproducible(ch):
    from hack.data import build_inventory

    n = build_inventory(AS_OF)
    assert n == len(ITEMS) * len(STORES)
    inv = q("SELECT * FROM {T}.inventory FINAL WHERE as_of = {d:Date}", d=AS_OF)
    assert set(inv.source) == {"synthetic"}
    in_a_band = sum(inv.cover_days.between(lo, hi) for _, lo, hi in COVER_BANDS)
    assert (in_a_band == 1).all()  # chaque couverture tombe dans une tranche, et une seule
    assert inv.cover_days.nunique() > 3  # les couvertures varient : ruptures et excédents

    # on_hand = ventes moyennes des 28 jours finissant à AS_OF × couverture (le futur ignoré)
    win = ch[(ch.ts.dt.date > AS_OF - timedelta(days=28)) & (ch.ts.dt.date <= AS_OF)]
    avg = win.groupby("series_id").value.sum() / 28
    for r in inv.itertuples():
        sid = f"{r.item_id}_{r.store_id}"
        assert r.on_hand == pytest.approx(np.ceil(avg[sid] * r.cover_days))
    spike = inv[inv.item_id == "FOODS_3_999"]
    assert (spike.on_hand == 0).all()

    assert build_inventory(AS_OF) == n  # rejouer ne duplique pas
    again = q("SELECT * FROM {T}.inventory FINAL WHERE as_of = {d:Date}", d=AS_OF)
    key = ["store_id", "item_id"]
    pd.testing.assert_series_equal(
        inv.sort_values(key).on_hand.reset_index(drop=True),
        again.sort_values(key).on_hand.reset_index(drop=True),
    )

    # Le tirage dépend de la date : une semaine plus tôt, les couvertures ne sont pas les mêmes.
    earlier = AS_OF - timedelta(days=7)
    assert build_inventory(earlier) == n
    before = q("SELECT * FROM {T}.inventory FINAL WHERE as_of = {d:Date}", d=earlier)
    assert (
        inv.sort_values(key).cover_days.to_numpy() != before.sort_values(key).cover_days.to_numpy()
    ).any()


def test_cover_bands_keep_stockouts_a_minority(ch):
    # Sur 100 000 tirages, les parts suivent COVER_BANDS : 15 % de ruptures, pas la moitié.
    draws = q(
        f"SELECT {cover_sql()} AS cover FROM "
        "(SELECT cityHash64(toString(number), toDate('2016-04-24'), 42) AS h FROM numbers(100000))"
    ).cover
    for share, lo, hi in COVER_BANDS:
        assert draws.between(lo, hi).mean() == pytest.approx(share / 100, abs=0.01)
    assert (draws < 28).mean() < 0.2


def test_cover_sql_rejects_bad_bands():
    with pytest.raises(ValueError):
        cover_sql(((50, 3, 21), (40, 28, 42)))  # parts qui ne font pas 100
    with pytest.raises(ValueError):
        cover_sql(((100, 30, 20),))  # min > max


@pytest.mark.parametrize("level", ["item", "dept"])
@pytest.mark.parametrize("freq", ["D", "W"])
def test_select_series_never_returns_after_as_of(ch, level, freq):
    from hack.data import select_series

    df = select_series(None, None, AS_OF, top_n=100, level=level, freq=freq)
    assert not df.empty
    assert df.ts.max().date() <= AS_OF
    assert df.ts.max().date() == AS_OF  # le dernier point est as_of lui-même


def test_select_series_top_n_per_store_ignores_the_future(ch):
    from hack.data import select_series

    df = select_series("CA", "FOODS", AS_OF, top_n=2)
    per_store = df.groupby("store_id").series_id.nunique()
    assert per_store.to_dict() == {"CA_1": 2, "CA_2": 2}
    assert set(df.state_id) == {"CA"} and set(df.cat_id) == {"FOODS"}
    assert not df.item_id.eq("FOODS_3_999").any()  # sa vente future ne compte pas
    assert set(df.item_id) == {"FOODS_3_090", "FOODS_1_001"}
    assert df.groupby("series_id").size().eq(SEEN).all()


def test_select_series_weekly_ends_on_as_of(ch):
    from hack.data import select_series

    daily = select_series("TX", "HOBBIES", AS_OF, top_n=5)
    weekly = select_series("TX", "HOBBIES", AS_OF, top_n=5, freq="W")
    assert set(weekly.series_id) == set(daily.series_id)
    for sid, g in weekly.groupby("series_id"):
        assert g.ts.diff().dropna().eq(pd.Timedelta(days=7)).all()
        assert len(g) == SEEN // 7  # semaines complètes seulement
        d = daily[daily.series_id == sid]
        last_week = d[d.ts.dt.date > AS_OF - timedelta(days=7)].value.sum()
        assert g.iloc[-1].value == pytest.approx(last_week)


def test_weekly_views_exist(ch):
    w = q("SELECT count() AS n, max(n_days) AS m FROM {T}.series_dept_store_weekly")
    assert w.n[0] > 0 and w.m[0] == 7
    w = q("SELECT count() AS n FROM {T}.series_weekly")
    assert w.n[0] > 0


def test_foreign_m5_ids_are_ignored(ch):
    meta = q("SELECT series_id FROM {T}.series_meta FINAL")
    assert not meta.series_id.str.startswith("m5_").any()
    w = q("SELECT uniqExact(series_id) AS n FROM {T}.series_weekly")
    assert w.n[0] == len(ITEMS) * len(STORES)


def test_load_m5_from_table(ch):
    """Copie depuis une table `m5_sales` (format de la base partagée), top N par catégorie."""
    from hack import data

    c = db.client()
    c.command(
        f"CREATE TABLE {db.T}.m5_sales (id String, item_id String, dept_id String, "
        "cat_id String, store_id String, state_id String, date Date, sales UInt32) "
        "ENGINE = MergeTree ORDER BY (store_id, item_id, date)"
    )
    rows = ch[ch.series_id.str.match(r"^[A-Z]+_\d_\d+_")].copy()
    parts = rows.series_id.str.split("_", expand=True)
    sales = pd.DataFrame(
        {
            "id": rows.series_id,
            "item_id": parts[0] + "_" + parts[1] + "_" + parts[2],
            "dept_id": parts[0] + "_" + parts[1],
            "cat_id": parts[0],
            "store_id": parts[3] + "_" + parts[4],
            "state_id": parts[3],
            "date": rows.ts.dt.date,
            "sales": rows.value.astype("uint32"),
        }
    )
    c.insert_df(f"{db.T}.m5_sales", sales)

    out = data.load_m5(1, force=True)
    assert out["source"] == "table"
    assert out["items"] == 3  # 1 produit par catégorie, les mêmes dans tous les magasins
    assert out["item_series"] == 3 * len(STORES)
    # le bruit `m5_...` n'a pas été effacé, et n'est pas compté
    assert q("SELECT count() AS n FROM {T}.raw_series WHERE series_id LIKE 'm5_%'").n[0] > 0
    data.load_m5(force=True)  # remet le jeu complet pour les autres tests
