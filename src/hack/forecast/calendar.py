"""Covariables connues passées à Timestral. Recette des commentaires de l'issue #3.

MercierCharles, banc d'essai PR #12, confirmé sur 14 fenêtres dans #13 :
SNAP de l'État + magasin fermé le 25 décembre + jours fériés fédéraux US.
Forme `(séries, 3, contexte + horizon)`. Les trois canaux valent 0 ou 1.

Au pas hebdomadaire, chaque pas est le max (au moins un jour) des sept drapeaux
quotidiens de la semaine, SNAP compris. Une somme dépasserait 1 et Timestral
ne traiterait plus le canal comme un indicateur.
"""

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
) -> np.ndarray:
    """`(B, 3, T+H)` aligné comme la matrice de ventes : les séries courtes sont à droite."""
    lengths = [len(np.asarray(group["value"])) for group in groups]
    width = max(lengths) if lengths else 0
    out = np.zeros((len(groups), len(CHANNELS), width + horizon), dtype=np.float64)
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
        out[i, :, pad : pad + context.shape[1]] = context
        out[i, :, width:] = ahead
    return out
