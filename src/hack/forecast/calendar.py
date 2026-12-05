"""Covariables connues passées à Timestral. Recette des commentaires de l'issue #3.

MercierCharles, banc d'essai PR #12, confirmé sur 14 fenêtres dans #13 :
SNAP de l'État + magasin fermé le 25 décembre + jours fériés fédéraux US.
Forme `(séries, 3, contexte + horizon)`. Les trois canaux valent 0 ou 1.

Au pas hebdomadaire, chaque pas est le max (au moins un jour) des sept drapeaux
quotidiens de la semaine, SNAP compris. Une somme dépasserait 1 et Timestral
ne traiterait plus le canal comme un indicateur.
"""

import os

import numpy as np
import pandas as pd
from pandas.tseries.holiday import USFederalHolidayCalendar

from hack import db

CHANNELS = ("snap", "closed", "fed_holiday")


def load_m5_calendar() -> pd.DataFrame | None:
    """`m5_calendar` indexé par date, ou None si la table n'est pas là."""
    try:
        client = db.client()
        found = client.query(
            "SELECT count() FROM system.tables WHERE database = {db:String} AND name = 'm5_calendar'",
            parameters={"db": db.T},
        ).result_rows[0][0]
        if not found:
            return None
        frame = client.query_df(f"SELECT * FROM {db.T}.m5_calendar")
    except Exception:  # noqa: BLE001 - l'absence du calendrier ne bloque pas la chaîne
        return None
    if frame.empty:
        return None
    date_col = next((col for col in frame.columns if str(col).lower() == "date"), None)
    if date_col is None:
        return None
    out = frame.copy()
    out.index = _naive(out[date_col])
    return out


def _naive(values) -> pd.DatetimeIndex:
    # DatetimeIndex d'abord : sur une Series (colonne `date` lue dans ClickHouse), `tz_convert`
    # s'applique à l'index de la Series et lève « index is not a valid DatetimeIndex ».
    ts = pd.DatetimeIndex(pd.to_datetime(values, utc=True))
    return ts.tz_convert("UTC").tz_localize(None).normalize()


def _snap_column(calendar: pd.DataFrame, state: str) -> str | None:
    wanted = f"snap_{state}"
    if wanted in calendar.columns:
        return wanted
    folded = {str(col).casefold(): col for col in calendar.columns}
    return folded.get(wanted.casefold())


def _daily_channels(
    idx: pd.DatetimeIndex,
    state: str,
    calendar: pd.DataFrame | None,
    holidays: pd.DatetimeIndex,
) -> np.ndarray:
    """`(3, len)` : snap_{state}, closed le 25/12, fed_holiday. Comme le commentaire #3."""
    if len(idx) == 0:
        return np.zeros((len(CHANNELS), 0), dtype=np.float64)
    days = _naive(idx)
    snap = np.zeros(len(days), dtype=np.float64)
    if calendar is not None:
        col = _snap_column(calendar, state)
        if col is not None:
            snap = calendar[col].reindex(days).fillna(0).to_numpy(dtype=np.float64)
    closed = ((days.month == 12) & (days.day == 25)).astype(np.float64)
    fed = days.isin(holidays).astype(np.float64)
    return np.stack([snap, closed, fed])


def _weekly_channels(
    ends: pd.DatetimeIndex,
    state: str,
    calendar: pd.DataFrame | None,
    holidays: pd.DatetimeIndex,
) -> np.ndarray:
    cols = []
    for end in _naive(ends):
        window = pd.date_range(end - pd.Timedelta(days=6), end, freq="D")
        cols.append(_daily_channels(window, state, calendar, holidays).max(axis=1))
    if not cols:
        return np.zeros((len(CHANNELS), 0), dtype=np.float64)
    return np.stack(cols, axis=1)


def _holiday_index(start: pd.Timestamp, end: pd.Timestamp) -> pd.DatetimeIndex:
    if pd.isna(start) or pd.isna(end):
        return pd.DatetimeIndex([])
    days = USFederalHolidayCalendar().holidays(start, end)
    return pd.DatetimeIndex(days).normalize()


def known_covariates(
    groups: list[dict],
    horizon: int,
    freq: str,
    calendar: pd.DataFrame | None,
    prices: pd.DataFrame | None = None,
    with_price: bool = False,
) -> np.ndarray:
    """`(B, 3, T+H)` aligné comme la matrice de ventes : les séries courtes sont à droite.

    Avec `with_price=True`, un quatrième canal, `(B, 4, T+H)` : prix relatif (voir
    `_price_channel`). Par défaut, sortie identique à la version sans prix.
    """
    lengths = [len(np.asarray(group["value"])) for group in groups]
    width = max(lengths) if lengths else 0
    n_channels = len(CHANNELS) + (1 if with_price else 0)
    out = np.zeros((len(groups), n_channels, width + horizon), dtype=np.float64)
    if with_price:
        out[:, len(CHANNELS), :] = 1.0
    weekly = freq not in {"D", "1D"}
    step = "7D" if weekly else "D"
    spans: list[pd.Timestamp] = []
    for group in groups:
        ts = pd.to_datetime(pd.Series(group["ts"]), utc=True)
        if len(ts) == 0:
            continue
        future = pd.date_range(ts.iloc[-1], periods=horizon + 1, freq=step)[1:]
        spans.extend(_naive(list(ts) + list(future)))
    if weekly and spans:
        ends = pd.DatetimeIndex(spans)
        expanded = []
        for end in ends:
            expanded.extend(pd.date_range(end - pd.Timedelta(days=6), end, freq="D"))
        spans = expanded
    holidays = _holiday_index(min(spans), max(spans)) if spans else pd.DatetimeIndex([])

    for i, group in enumerate(groups):
        ts = pd.to_datetime(pd.Series(group["ts"]), utc=True)
        if len(ts) == 0:
            continue
        future = pd.date_range(ts.iloc[-1], periods=horizon + 1, freq=step)[1:]
        state = str(group.get("state_id") or "")
        if weekly:
            context = _weekly_channels(pd.DatetimeIndex(ts), state, calendar, holidays)
            ahead = _weekly_channels(pd.DatetimeIndex(future), state, calendar, holidays)
        else:
            context = _daily_channels(pd.DatetimeIndex(ts), state, calendar, holidays)
            ahead = _daily_channels(pd.DatetimeIndex(future), state, calendar, holidays)
        pad = width - context.shape[1]
        out[i, : len(CHANNELS), pad : pad + context.shape[1]] = context
        out[i, : len(CHANNELS), width:] = ahead
        if with_price:
            ts_index = pd.DatetimeIndex(ts)
            out[i, len(CHANNELS), pad:] = _price_channel(prices, group, ts_index, horizon)
    return out


# --- Prix en covariable connue, désactivé par défaut (HACK_PRICE_COVARIATE=1) ---


def price_enabled() -> bool:
    """Vrai si `HACK_PRICE_COVARIATE=1`. Sinon la chaîne garde ses trois canaux."""
    return os.environ.get("HACK_PRICE_COVARIATE", "").strip() == "1"


def load_prices(groups: list[dict], as_of) -> pd.DataFrame | None:
    """Prix quotidiens `(store_id, item_id, date, sell_price)` en UNE requête pour `groups`.

    Seuls les jours `date <= as_of` sont lus : aucun prix postérieur à la date du run.
    None si la table manque ou en cas d'erreur (le canal vaut alors 1.0).
    """
    pairs = sorted({(str(g.get("store_id")), str(g.get("item_id"))) for g in groups})
    if not pairs:
        return None
    try:
        frame = db.client().query_df(
            "SELECT p.store_id AS store_id, p.item_id AS item_id, c.date AS date,"
            " p.sell_price AS sell_price"
            f" FROM {db.T}.m5_prices AS p"
            f" INNER JOIN {db.T}.m5_calendar AS c ON c.wm_yr_wk = p.wm_yr_wk"
            " WHERE c.date <= {as_of:Date}"
            " AND (p.store_id, p.item_id) IN {pairs:Array(Tuple(String, String))}",
            parameters={"as_of": as_of, "pairs": pairs},
        )
    except Exception:  # noqa: BLE001 - sans prix, le canal reste à 1.0
        return None
    if frame.empty:
        return None
    return frame


def _price_series(prices: pd.DataFrame | None, group: dict) -> pd.Series:
    """Prix quotidien de la série, indexé par date naïve, trié. Vide si inconnu."""
    if prices is None or prices.empty:
        return pd.Series(dtype=np.float64)
    mask = (prices["store_id"].astype(str) == str(group.get("store_id"))) & (
        prices["item_id"].astype(str) == str(group.get("item_id"))
    )
    part = prices.loc[mask]
    if part.empty:
        return pd.Series(dtype=np.float64)
    out = pd.Series(part["sell_price"].to_numpy(dtype=np.float64), index=_naive(part["date"]))
    return out[~out.index.duplicated(keep="last")].sort_index()


def _price_channel(
    prices: pd.DataFrame | None,
    group: dict,
    ts: pd.DatetimeIndex,
    horizon: int,
) -> np.ndarray:
    """`(len(ts) + horizon,)` : prix / prix moyen de l'historique, reporté vers l'avant.

    Coupure au dernier pas de l'historique de la série : le futur reçoit le dernier
    prix connu, jamais un prix lu après. Prix manquant → 1.0. Au pas hebdomadaire,
    chaque pas prend le prix du dernier jour de la semaine.
    """
    width = len(ts) + horizon
    series = _price_series(prices, group).dropna()
    days = _naive(ts)
    if series.empty or len(days) == 0:
        return np.ones(width, dtype=np.float64)
    cutoff = days[-1]
    series = series[series.index <= cutoff]
    if series.empty:
        return np.ones(width, dtype=np.float64)
    mean = float(series.mean())
    if not np.isfinite(mean) or mean <= 0:
        return np.ones(width, dtype=np.float64)
    daily = series.reindex(pd.date_range(series.index[0], cutoff, freq="D")).ffill()
    hist = (daily.reindex(days) / mean).fillna(1.0).to_numpy(dtype=np.float64)
    last = float(series.iloc[-1]) / mean
    return np.concatenate([hist, np.full(horizon, last)])
