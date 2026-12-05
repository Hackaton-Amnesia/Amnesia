"""Holdout du jury (règle 4) : charger le fichier publié au jugement, noter la prévision gelée.

    uv run python scripts/holdout.py forecast --run-id holdout-jury --as-of 2016-05-22
    uv run python scripts/holdout.py ingest <fichier>
    uv run python scripts/holdout.py score --run-id holdout-jury

Mode d'emploi complet : docs/HOLDOUT.md. Schéma des deux tables : sql/holdout.sql.

Hypothèse sur le fichier du jury (inconnu à ce jour). Trois formes sont reconnues, CSV ou Parquet :
- long : une ligne par série et par jour, colonnes `id|series_id`, `date|ts|timestamp`,
  `sales|value|target` (ou `d` = `d_1942` à la place de la date) ;
- large M5 : une ligne par série, une colonne par jour `d_1942`, `d_1943`, … (`d_1` = 2011-01-29),
  ou `F1`…`F28` avec `--start` (premier jour du holdout) ;
- tableaux (source Hugging Face) : une ligne par série, `timestamp` et `target` en listes.
L'identifiant de série est `produit_magasin` (`FOODS_3_090_TX_1`), comme dans `raw_series` ;
un suffixe `_validation` ou `_evaluation` est retiré. Toute autre forme arrête la commande avec
un message, sans rien écrire.

Ce script ne crée que `holdout_sales` et `holdout_scores`, et n'insère que dans ces deux tables.
Il n'écrit jamais dans `m5_sales` ni `raw_series`. `forecast` appelle `hack.forecast.run` tel quel.
"""

import argparse
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import NamedTuple

import numpy as np
import pandas as pd

import hack.forecast  # noqa: F401  à importer avant hack.backtest (import circulaire sur main)
from hack import db
from hack.backtest import metrics
from hack.config import ROOT
from hack.forecast.signals import DAILY_HORIZON, SEASON_DAYS

M5_DAY_ONE = date(2011, 1, 29)  # jour `d_1` du calendrier M5
ID_COLUMNS = ("series_id", "id", "unique_id")
DATE_COLUMNS = ("ts", "date", "timestamp", "ds", "day")
VALUE_COLUMNS = ("value", "sales", "target", "y", "demand", "units")
NAIVE = "seasonal_naive"
OVERALL = "__all__"
METRICS = ("mae", "rmse", "mape", "mase", "wql", "coverage_80")

_SUFFIX = re.compile(r"_(validation|evaluation)$")
_DAY = re.compile(r"^d_(\d+)$")
_STEP = re.compile(r"^F(\d+)$", re.IGNORECASE)


class HoldoutError(Exception):
    """Fichier ou état inattendu. Le message, en français, dit quoi faire."""


class Parsed(NamedTuple):
    long: pd.DataFrame  # series_id, ts (minuit UTC), value
    shape: str  # forme reconnue
    notes: list[str]  # ce qui a été écarté


# --- Lecture du fichier -------------------------------------------------------------------


def read_file(path: Path) -> pd.DataFrame:
    if not path.is_file():
        raise HoldoutError(f"fichier introuvable : {path}")
    name = path.name.lower()
    if name.endswith((".parquet", ".pq")):
        return pd.read_parquet(path)
    if name.endswith((".csv", ".csv.gz", ".tsv", ".txt")):
        # sep=None : pandas devine le séparateur (virgule, point-virgule, tabulation).
        return pd.read_csv(path, sep=None, engine="python")
    raise HoldoutError(f"extension inconnue : {path.name}. Attendu : .csv, .csv.gz ou .parquet.")


def _unknown_shape(frame: pd.DataFrame, why: str) -> HoldoutError:
    columns = ", ".join(str(c) for c in list(frame.columns)[:12])
    more = " …" if len(frame.columns) > 12 else ""
    return HoldoutError(
        f"forme de fichier inconnue ({why}).\n"
        f"  Colonnes lues : {columns}{more}\n"
        f"  Formes reconnues :\n"
        f"    long    : {'|'.join(ID_COLUMNS)} ; {'|'.join(DATE_COLUMNS)} (ou d) ; "
        f"{'|'.join(VALUE_COLUMNS)}\n"
        f"    large   : id (ou item_id + store_id) ; d_1942, d_1943, … ou F1…F28 avec --start\n"
        f"    tableaux: id ; timestamp et target en listes\n"
        f"  Rien n'a été écrit. Voir docs/HOLDOUT.md, « Si la forme du fichier est inattendue »."
    )


def _is_list(cell) -> bool:
    return isinstance(cell, list | tuple | np.ndarray)


def to_long(frame: pd.DataFrame, *, start: date | None = None, since: date | None = None) -> Parsed:
    """Ramène le fichier du jury à `series_id, ts, value`. Ne lit ni n'écrit aucune base.

    `start` : premier jour, pour des colonnes `F1`…`Fn` qui ne portent pas de date.
    `since` : ne garde que les jours à partir de cette date (un fichier peut contenir l'historique).
    """
    notes: list[str] = []
    lower = {str(c).strip().lower(): c for c in frame.columns}
    id_col = next((lower[n] for n in ID_COLUMNS if n in lower), None)
    if id_col is not None:
        ids = frame[id_col].astype(str).str.strip()
    elif "item_id" in lower and "store_id" in lower:
        ids = frame[lower["item_id"]].astype(str) + "_" + frame[lower["store_id"]].astype(str)
    else:
        raise _unknown_shape(frame, "pas de colonne d'identifiant de série")

    # Le fichier de soumission Kaggle contient les deux fenêtres : on garde `_evaluation`.
    evaluation, validation = ids.str.endswith("_evaluation"), ids.str.endswith("_validation")
    if evaluation.any() and validation.any():
        notes.append(f"{int(validation.sum())} lignes `_validation` écartées (`_evaluation` gardé)")
        frame, ids = frame[evaluation], ids[evaluation]
    ids = ids.str.replace(_SUFFIX, "", regex=True)

    day_cols = {c: int(m.group(1)) for c in frame.columns if (m := _DAY.match(str(c).strip()))}
    step_cols = {c: int(m.group(1)) for c in frame.columns if (m := _STEP.match(str(c).strip()))}
    date_col = next((lower[n] for n in DATE_COLUMNS if n in lower), None)
    value_col = next((lower[n] for n in VALUE_COLUMNS if n in lower), None)

    if day_cols or step_cols:
        if day_cols:
            shape = "large M5 (colonnes d_N)"
            days = {c: M5_DAY_ONE + timedelta(days=n - 1) for c, n in day_cols.items()}
        elif start is None:
            raise HoldoutError(
                "colonnes F1…Fn sans date : relancer avec --start AAAA-MM-JJ "
                "(premier jour du holdout, 2016-05-23 pour la fenêtre privée de M5)."
            )
        else:
            shape = f"large (colonnes F1…Fn à partir du {start})"
            days = {c: start + timedelta(days=n - 1) for c, n in step_cols.items()}
        first, last = min(days.values()), max(days.values())
        if since is not None:  # avant de déplier : un fichier avec tout l'historique est gros
            days = {c: d for c, d in days.items() if d >= since}
        wide = frame[list(days)].copy()
        wide.insert(0, "series_id", ids.to_numpy())
        long = wide.melt(id_vars="series_id", var_name="column", value_name="value")
        long["ts"] = pd.to_datetime(long.pop("column").map(days), utc=True)
    elif value_col is not None and (date_col is not None or "d" in lower):
        long = pd.DataFrame({"series_id": ids.to_numpy(), "value": frame[value_col].to_numpy()})
        if date_col is None:
            shape = "long (jour M5 dans la colonne d)"
            number = frame[lower["d"]].astype(str).str.extract(_DAY.pattern)[0]
            if number.isna().any():
                raise _unknown_shape(frame, "la colonne d ne contient pas que des d_N")
            offsets = pd.to_timedelta(number.astype(int).to_numpy() - 1, unit="D")
            long["ts"] = pd.Timestamp(M5_DAY_ONE, tz="UTC") + offsets
        elif len(frame) and _is_list(frame[date_col].iloc[0]):
            shape = "tableaux (une ligne par série, dates et valeurs en listes)"
            stamps, values = frame[date_col].tolist(), frame[value_col].tolist()
            if any(len(s) != len(v) for s, v in zip(stamps, values, strict=True)):
                raise _unknown_shape(
                    frame, "listes de dates et de valeurs de longueurs différentes"
                )
            long = pd.DataFrame(
                {
                    "series_id": np.repeat(ids.to_numpy(), [len(s) for s in stamps]),
                    "value": np.concatenate([np.asarray(v, dtype=np.float64) for v in values]),
                    "ts": np.concatenate([np.asarray(s) for s in stamps]),
                }
            )
        else:
            shape = "long (une ligne par série et par jour)"
            long["ts"] = frame[date_col].to_numpy()
        long["ts"] = pd.to_datetime(long["ts"], utc=True, errors="coerce").dt.normalize()
        if long["ts"].isna().any():
            raise HoldoutError(f"{int(long['ts'].isna().sum())} dates illisibles dans le fichier.")
        first, last = long["ts"].min().date(), long["ts"].max().date()
        if since is not None:
            long = long[long["ts"] >= pd.Timestamp(since, tz="UTC")]
    else:
        raise _unknown_shape(frame, "ni colonnes de jours d_N / F1…Fn, ni couple date + ventes")

    long["value"] = pd.to_numeric(long["value"], errors="coerce")
    missing = int(long["value"].isna().sum())
    if missing:
        notes.append(f"{missing} valeurs vides ou non numériques écartées")
        long = long[long["value"].notna()]
    if long.empty:
        if since is None:
            raise HoldoutError("le fichier ne contient aucune vente lisible.")
        raise HoldoutError(
            f"aucune ligne à partir du {since} : le fichier couvre {first} → {last}.\n"
            f"  Si le jury note une autre fenêtre, relancer avec --since {first} "
            f"(et prévoir avec un as_of égal à la veille)."
        )
    if long.duplicated(["series_id", "ts"]).any():
        n = int(long.duplicated(["series_id", "ts"]).sum())
        raise HoldoutError(
            f"{n} doublons (même série, même jour) dans le fichier : rien n'est écrit."
        )
    long = long.sort_values(["series_id", "ts"], ignore_index=True)
    return Parsed(long[["series_id", "ts", "value"]], shape, notes)


# --- Calcul de la note (aucune base) --------------------------------------------------------


def score_frames(
    forecasts: pd.DataFrame,
    holdout: pd.DataFrame,
    history: dict[str, np.ndarray],
    *,
    season: int = SEASON_DAYS,
) -> pd.DataFrame:
    """Note chaque série sur les jours présents des deux côtés, puis l'ensemble.

    `forecasts` : une trajectoire par série, colonnes series_id, step (1…h), ts, median,
    quantile_levels, quantiles, et model_name si connu. `holdout` : series_id, ts, value.
    `history` : les ventes de chaque série jusqu'à `as_of` inclus, dans l'ordre des jours.

    Référence : naïf saisonnier, la dernière semaine connue répétée sur l'horizon. Le MASE des
    deux modèles est divisé par la même échelle (erreur du naïf à 7 jours sur l'historique).
    Renvoie une ligne par série et par modèle, puis une ligne `__all__` par modèle : la moyenne
    des séries dont la métrique est finie (même règle que la table `backtests`).
    """
    model = str(forecasts["model_name"].iloc[0]) if "model_name" in forecasts else "timestral"
    actuals = holdout.rename(columns={"value": "actual"})[["series_id", "ts", "actual"]]
    joined = forecasts.merge(actuals, on=["series_id", "ts"], how="inner")
    rows = []
    for series_id, part in joined.groupby("series_id", sort=True):
        part = part.sort_values("step")
        actual = part["actual"].to_numpy(dtype=np.float64)
        median = part["median"].to_numpy(dtype=np.float64)
        # Float32 en base : 0.1 revient 0.10000000149, on arrondit pour retrouver q10 et q90.
        levels = [round(float(level), 4) for level in part["quantile_levels"].iloc[0]]
        quantiles = np.asarray([list(q) for q in part["quantiles"]], dtype=np.float64)
        past = np.asarray(history.get(series_id, []), dtype=np.float64)
        steps = part["step"].to_numpy(dtype=int)
        with np.errstate(divide="ignore", invalid="ignore"):  # série à ventes nulles : WQL infini
            got = metrics(actual, median, past, season, quantiles, levels)
            if len(past) >= season:
                naive_path = np.resize(past[-season:], steps.max())[steps - 1]
                naive = metrics(actual, naive_path, past, season)
            else:
                naive = dict.fromkeys(METRICS, float("nan"))
        for name, scores in ((model, got), (NAIVE, naive)):
            rows.append(
                {
                    "series_id": series_id,
                    "model_name": name,
                    "n_series": 1,
                    "n_points": len(actual),
                    **{key: scores[key] for key in METRICS},
                }
            )
    columns = ["series_id", "model_name", "n_series", "n_points", *METRICS]
    per_series = pd.DataFrame(rows, columns=columns)
    if per_series.empty:
        return per_series
    overall = []
    for name in (model, NAIVE):
        part = per_series[per_series["model_name"] == name]
        means = {}
        for key in METRICS:
            finite = part[key][np.isfinite(part[key])]
            means[key] = float(finite.mean()) if len(finite) else float("nan")
        overall.append(
            {
                "series_id": OVERALL,
                "model_name": name,
                "n_series": len(part),
                "n_points": int(part["n_points"].sum()),
                **means,
            }
        )
    return pd.concat([per_series, pd.DataFrame(overall, columns=columns)], ignore_index=True)


def format_scores(scores: pd.DataFrame, *, details: bool = False) -> str:
    """Tableau texte : la ligne d'ensemble de chaque modèle, et chaque série si `details`."""
    shown = scores if details else scores[scores["series_id"] == OVERALL]

    def cell(value: float) -> str:
        return f"{value:.3f}" if np.isfinite(value) else "—"

    header = f"{'série':<28}{'modèle':<28}{'jours':>6}{'MASE':>8}{'WQL':>8}{'couv.':>8}{'MAE':>9}"
    lines = [header, "-" * len(header)]
    for row in shown.itertuples():
        label = "ENSEMBLE" if row.series_id == OVERALL else row.series_id
        lines.append(
            f"{label:<28}{row.model_name:<28}{row.n_points:>6}{cell(row.mase):>8}"
            f"{cell(row.wql):>8}{cell(row.coverage_80):>8}{cell(row.mae):>9}"
        )
    return "\n".join(lines)


# --- ClickHouse -----------------------------------------------------------------------------


def init_schema() -> None:
    """Crée `holdout_sales` et `holdout_scores` si elles manquent. Ne touche à rien d'autre."""
    sql = (ROOT / "sql" / "holdout.sql").read_text().replace("{db}", db.T)
    lines = [
        re.sub(r"\s+--.*$", "", ln) for ln in sql.splitlines() if not ln.strip().startswith("--")
    ]
    for statement in "\n".join(lines).split(";"):
        if statement.strip():
            db.client().command(statement)


def _last_known_day() -> date:
    """Dernier jour de l'historique que la prévision peut lire."""
    return (
        db.client()
        .query(f"SELECT toDate(max(ts)) FROM {db.T}.raw_series WHERE source = 'm5'")
        .result_rows[0][0]
    )


def _live_forecasts(run_id: str, horizon: int) -> pd.DataFrame:
    """La trajectoire quotidienne `live` de `horizon` jours de chaque série de l'exécution.

    `forecast.run` écrit aussi les préfixes (1 et 7 jours) et le trimestre hebdomadaire sous
    d'autres `forecast_id` : on ne garde que les `forecast_id` de `horizon` pas espacés d'un jour.
    """
    return db.client().query_df(
        f"""
        SELECT series_id, step, ts, median, quantile_levels, quantiles,
               model_name, context_end, made_at
        FROM {db.T}.forecasts
        WHERE run_id = {{run_id:String}} AND purpose = 'live' AND forecast_id IN (
            SELECT forecast_id FROM {db.T}.forecasts
            WHERE run_id = {{run_id:String}} AND purpose = 'live'
            GROUP BY forecast_id
            HAVING count() = {{h:UInt32}} AND dateDiff('day', min(ts), max(ts)) = {{h:UInt32}} - 1
        )
        ORDER BY series_id, step
        """,
        parameters={"run_id": run_id, "h": horizon},
    )


def _holdout(lo: datetime, hi: datetime) -> pd.DataFrame:
    return db.client().query_df(
        f"""
        SELECT series_id, ts, argMax(value, loaded_at) AS value, max(loaded_at) AS last_loaded_at
        FROM {db.T}.holdout_sales
        WHERE ts >= {{lo:DateTime64(3, 'UTC')}} AND ts <= {{hi:DateTime64(3, 'UTC')}}
        GROUP BY series_id, ts
        """,
        parameters={"lo": lo, "hi": hi},
    )


def _history(context_end: dict[str, datetime], batch: int = 500) -> dict[str, np.ndarray]:
    """Ventes de `raw_series` jusqu'au dernier jour vu par le modèle, série par série."""
    out: dict[str, np.ndarray] = {}
    ids = sorted(context_end)
    for start in range(0, len(ids), batch):
        chunk = ids[start : start + batch]
        frame = db.client().query_df(
            f"""
            SELECT series_id, ts, value FROM {db.T}.raw_series FINAL
            WHERE series_id IN {{ids:Array(String)}} AND ts <= {{hi:DateTime64(3, 'UTC')}}
            ORDER BY series_id, ts
            """,
            parameters={"ids": chunk, "hi": max(context_end[s] for s in chunk)},
        )
        frame["ts"] = _utc(frame["ts"])  # query_df rend des dates sans fuseau
        for series_id, part in frame.groupby("series_id", sort=False):
            seen = part[part["ts"] <= context_end[series_id]]
            out[series_id] = seen["value"].to_numpy(dtype=np.float64)
    return out


def _utc(column: pd.Series) -> pd.Series:
    return pd.to_datetime(column, utc=True)


# --- Commandes ------------------------------------------------------------------------------


def cmd_forecast(args: argparse.Namespace) -> None:
    """La prévision gelée : `hack.forecast.run`, comme l'API (`real_forecast`)."""
    from hack import data, forecast
    from hack.config import settings

    existing = db.client().query(
        f"SELECT count() FROM {db.T}.forecasts WHERE run_id = {{run_id:String}}",
        parameters={"run_id": args.run_id},
    )
    if existing.result_rows[0][0]:
        raise HoldoutError(
            f"l'exécution {args.run_id} existe déjà : `forecast.run` l'effacerait. "
            f"Choisir un autre --run-id, ou noter celle-ci directement avec `score`."
        )
    forecast.init_schema()
    data.build_inventory(args.as_of)
    states = [s.strip() for s in args.states.split(",") if s.strip()] if args.states else None
    out = forecast.run(args.run_id, args.as_of, states=states, top_n=args.top_n)
    backtest = out["backtest"]
    print(f"Exécution {out['run_id']} : as_of {out['as_of']}, modèle {settings.timestral_model}")
    print(
        f"  {out['n_series_daily']} séries, {out['horizon_days']} jours, {out['elapsed_s']:.0f} s"
    )
    print(
        f"  backtest interne (28 jours avant as_of) : MASE {backtest['mase']:.3f}, "
        f"naïf {backtest['seasonal_naive_mase']:.3f}, couverture {backtest['coverage_80']:.2f}"
    )
    print(f"Suite : uv run python scripts/holdout.py score --run-id {out['run_id']}")


def cmd_ingest(args: argparse.Namespace) -> None:
    init_schema()
    since = args.since
    if since is None:
        since = _last_known_day() + timedelta(days=1)
        print(f"Jours gardés : à partir du {since} (lendemain de l'historique ; voir --since)")
    parsed = to_long(read_file(Path(args.file)), start=args.start, since=since)
    long = parsed.long
    for note in parsed.notes:
        print(f"Note : {note}")
    first, last = long["ts"].min().date(), long["ts"].max().date()
    print(f"Forme reconnue : {parsed.shape}")
    print(f"  {long['series_id'].nunique()} séries, {len(long)} lignes, {first} → {last}")
    if args.dry_run:
        print("--dry-run : rien n'est écrit.")
        return
    long = long.assign(loaded_at=db.now())
    db.client().insert_df(f"{db.T}.holdout_sales", long)
    print(f"Écrit dans {db.T}.holdout_sales : {len(long)} lignes.")


def cmd_score(args: argparse.Namespace) -> None:
    init_schema()
    forecasts = _live_forecasts(args.run_id, args.horizon)
    if forecasts.empty:
        raise HoldoutError(
            f"aucune prévision `live` de {args.horizon} jours pour l'exécution {args.run_id}. "
            f"Lancer d'abord : scripts/holdout.py forecast --run-id {args.run_id} --as-of <date>."
        )
    for column in ("ts", "context_end", "made_at"):
        forecasts[column] = _utc(forecasts[column])
    lo, hi = forecasts["ts"].min(), forecasts["ts"].max()
    holdout = _holdout(lo.to_pydatetime(), hi.to_pydatetime())
    if not holdout.empty:
        holdout["ts"], holdout["last_loaded_at"] = (
            _utc(holdout["ts"]),
            _utc(holdout["last_loaded_at"]),
        )
        holdout = holdout[holdout["series_id"].isin(set(forecasts["series_id"]))]
    n_forecast = forecasts["series_id"].nunique()
    if holdout.empty:
        raise HoldoutError(
            f"aucune vente du holdout ne correspond aux {n_forecast} séries prévues entre "
            f"{lo.date()} et {hi.date()}.\n"
            f"  Vérifier que `ingest` a été lancé, que le fichier couvre ces jours, et que ses "
            f"identifiants sont de la forme {forecasts['series_id'].iloc[0]}."
        )
    context_end = {
        series_id: stamp.to_pydatetime()
        for series_id, stamp in forecasts.groupby("series_id")["context_end"].first().items()
    }
    scores = score_frames(forecasts, holdout, _history(context_end))

    made_at, loaded_at = forecasts["made_at"].max(), holdout["last_loaded_at"].min()
    first, last = holdout["ts"].min().date(), holdout["ts"].max().date()
    as_of = forecasts["context_end"].max()
    scored_at = db.now()
    rows = scores.assign(
        run_id=args.run_id,
        context_end=as_of.to_pydatetime(),
        holdout_start=first,
        holdout_end=last,
        forecast_made_at=made_at.to_pydatetime(),
        holdout_loaded_at=loaded_at.to_pydatetime(),
        scored_at=scored_at,
    ).to_dict("records")
    db.insert_rows("holdout_scores", rows)

    overall = scores[scores["series_id"] == OVERALL].set_index("model_name")
    model = next(name for name in overall.index if name != NAIVE)
    n_scored, n_points = int(overall.loc[model, "n_series"]), int(overall.loc[model, "n_points"])
    order = "avant" if made_at <= loaded_at else "APRÈS"
    print(f"Holdout — exécution {args.run_id}, modèle {model}")
    print(f"  dernier jour vu par le modèle : {as_of.date()} ; jours notés : {first} → {last}")
    print(
        f"  séries notées : {n_scored} sur {n_forecast} prévues ; "
        f"{n_points} jours comparés sur {n_forecast * args.horizon} prévus"
    )
    print(
        f"  prévision écrite le {made_at:%Y-%m-%d %H:%M:%S} UTC, {order} le chargement du "
        f"holdout ({loaded_at:%Y-%m-%d %H:%M:%S} UTC)"
    )
    print()
    print(format_scores(scores, details=args.details))
    print()
    mase, naive_mase = overall.loc[model, "mase"], overall.loc[NAIVE, "mase"]
    if np.isfinite(mase) and np.isfinite(naive_mase) and naive_mase > 0:
        verdict = "mieux" if mase < naive_mase else "moins bien"
        print(
            f"MASE {mase:.3f} contre {naive_mase:.3f} pour le naïf saisonnier 7 jours : "
            f"{verdict} que la référence ({(1 - mase / naive_mase) * 100:+.1f} %)."
        )
    print(
        "Moyennes sur les séries dont la métrique est finie. couv. = part des réels dans q10–q90."
    )
    print(
        f"Écrit dans {db.T}.holdout_scores : {len(rows)} lignes (scored_at {scored_at:%H:%M:%S})."
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Holdout du jury : prévoir, charger, noter.")
    commands = parser.add_subparsers(dest="command", required=True)

    forecast = commands.add_parser("forecast", help="prévision gelée (hack.forecast.run)")
    forecast.add_argument("--run-id", required=True)
    forecast.add_argument("--as-of", required=True, type=date.fromisoformat, help="AAAA-MM-JJ")
    forecast.add_argument("--states", default="", help="ex. TX ou CA,TX,WI ; vide = tous")
    forecast.add_argument("--top-n", type=int, default=50, help="produits par État et catégorie")
    forecast.set_defaults(run=cmd_forecast)

    ingest = commands.add_parser("ingest", help="charger le fichier du jury dans holdout_sales")
    ingest.add_argument("file", help="CSV ou Parquet")
    ingest.add_argument("--start", type=date.fromisoformat, help="premier jour, pour F1…Fn")
    ingest.add_argument(
        "--since",
        type=date.fromisoformat,
        help="premier jour gardé (défaut : lendemain du dernier jour de raw_series)",
    )
    ingest.add_argument("--dry-run", action="store_true", help="lire et résumer, sans écrire")
    ingest.set_defaults(run=cmd_ingest)

    score = commands.add_parser("score", help="noter une exécution contre holdout_sales")
    score.add_argument("--run-id", required=True)
    score.add_argument("--horizon", type=int, default=DAILY_HORIZON, help="jours prévus (28)")
    score.add_argument("--details", action="store_true", help="afficher aussi chaque série")
    score.set_defaults(run=cmd_score)

    args = parser.parse_args(argv)
    try:
        args.run(args)
    except HoldoutError as error:
        print(f"ERREUR : {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
