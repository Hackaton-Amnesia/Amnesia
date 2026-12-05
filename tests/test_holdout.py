"""Holdout du jury : lecture des formes de fichier et calcul de la note. Ni base ni réseau."""

import importlib.util
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

_PATH = Path(__file__).resolve().parents[1] / "scripts" / "holdout.py"
_spec = importlib.util.spec_from_file_location("holdout_script", _PATH)
holdout = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(holdout)

LEVELS = [0.1, 0.5, 0.9]
MODEL = "mistralai/Timestral-5M"


def _day(text: str) -> pd.Timestamp:
    return pd.Timestamp(text, tz="UTC")


# --- Lecture du fichier -------------------------------------------------------------------


def test_long_format_with_m5_names():
    frame = pd.DataFrame(
        {
            "id": ["B_1_TX_1_evaluation", "A_1_TX_1_evaluation", "A_1_TX_1_evaluation"],
            "date": ["2016-05-23", "2016-05-24", "2016-05-23"],
            "sales": [4, 2, 1],
        }
    )
    parsed = holdout.to_long(frame)
    assert parsed.shape.startswith("long")
    assert list(parsed.long.columns) == ["series_id", "ts", "value"]
    assert parsed.long["series_id"].tolist() == ["A_1_TX_1", "A_1_TX_1", "B_1_TX_1"]
    assert parsed.long["ts"].tolist() == [
        _day("2016-05-23"),
        _day("2016-05-24"),
        _day("2016-05-23"),
    ]
    assert parsed.long["value"].tolist() == [1.0, 2.0, 4.0]


def test_long_format_with_our_names_and_since():
    frame = pd.DataFrame(
        {
            "series_id": ["A_1_TX_1"] * 3,
            "ts": pd.to_datetime(["2016-05-22", "2016-05-23", "2016-05-24"]),
            "value": [9.0, 1.0, 2.0],
        }
    )
    parsed = holdout.to_long(frame, since=date(2016, 5, 23))
    assert parsed.long["value"].tolist() == [1.0, 2.0]  # l'historique du fichier est écarté


def test_long_format_with_m5_day_column():
    frame = pd.DataFrame({"id": ["A_1_TX_1"] * 2, "d": ["d_1941", "d_1942"], "sales": [3, 5]})
    parsed = holdout.to_long(frame)
    assert parsed.long["ts"].tolist() == [_day("2016-05-22"), _day("2016-05-23")]


def test_wide_m5_format():
    frame = pd.DataFrame(
        {
            "id": ["A_1_TX_1_evaluation", "B_1_TX_1_evaluation"],
            "item_id": ["A_1", "B_1"],
            "store_id": ["TX_1", "TX_1"],
            "d_1": [7, 7],
            "d_1941": [8, 8],
            "d_1942": [1, 3],
            "d_1943": [2, 4],
        }
    )
    parsed = holdout.to_long(frame, since=date(2016, 5, 23))
    assert parsed.shape.startswith("large M5")
    assert parsed.long["series_id"].tolist() == ["A_1_TX_1", "A_1_TX_1", "B_1_TX_1", "B_1_TX_1"]
    assert parsed.long["ts"].tolist() == [_day("2016-05-23"), _day("2016-05-24")] * 2
    assert parsed.long["value"].tolist() == [1.0, 2.0, 3.0, 4.0]
    # Sans `since`, les quatre jours sont gardés, et d_1 est bien le 29 janvier 2011.
    everything = holdout.to_long(frame).long
    assert len(everything) == 8
    assert everything["ts"].min() == _day("2011-01-29")


def test_wide_format_without_id_builds_it_from_item_and_store():
    frame = pd.DataFrame({"item_id": ["A_1"], "store_id": ["TX_1"], "d_1942": [1]})
    assert holdout.to_long(frame).long["series_id"].tolist() == ["A_1_TX_1"]


def test_submission_format_needs_start_and_keeps_evaluation():
    frame = pd.DataFrame(
        {"id": ["A_1_TX_1_validation", "A_1_TX_1_evaluation"], "F1": [0, 5], "F2": [0, 6]}
    )
    with pytest.raises(holdout.HoldoutError, match="--start"):
        holdout.to_long(frame)
    parsed = holdout.to_long(frame, start=date(2016, 5, 23))
    assert parsed.long["value"].tolist() == [5.0, 6.0]
    assert parsed.long["ts"].tolist() == [_day("2016-05-23"), _day("2016-05-24")]
    assert any("_validation" in note for note in parsed.notes)


def test_array_format_one_row_per_series():
    days = np.array(["2016-05-23", "2016-05-24"], dtype="datetime64[D]")
    frame = pd.DataFrame(
        {
            "id": ["A_1_TX_1", "B_1_TX_1"],
            "timestamp": [days, days],
            "target": [np.array([1.0, 2.0]), np.array([3.0, 4.0])],
            "item_id": ["1", "1"],  # dans cette source, item_id n'est pas l'identifiant complet
        }
    )
    parsed = holdout.to_long(frame)
    assert parsed.shape.startswith("tableaux")
    assert parsed.long["series_id"].tolist() == ["A_1_TX_1", "A_1_TX_1", "B_1_TX_1", "B_1_TX_1"]
    assert parsed.long["ts"].tolist() == [_day("2016-05-23"), _day("2016-05-24")] * 2
    assert parsed.long["value"].tolist() == [1.0, 2.0, 3.0, 4.0]


def test_unknown_shape_fails_in_french_and_lists_the_columns():
    frame = pd.DataFrame({"produit": ["A"], "semaine": [1], "quantite": [2]})
    with pytest.raises(holdout.HoldoutError, match="forme de fichier inconnue") as error:
        holdout.to_long(frame)
    assert "produit, semaine, quantite" in str(error.value)
    with pytest.raises(holdout.HoldoutError, match="forme de fichier inconnue"):
        holdout.to_long(pd.DataFrame({"id": ["A_1_TX_1"], "quantite": [2]}))


def test_duplicates_empty_values_and_empty_window():
    frame = pd.DataFrame({"id": ["A", "A"], "date": ["2016-05-23"] * 2, "sales": [1, 2]})
    with pytest.raises(holdout.HoldoutError, match="doublons"):
        holdout.to_long(frame)
    gaps = pd.DataFrame(
        {"id": ["A", "A"], "date": ["2016-05-23", "2016-05-24"], "sales": [1, None]}
    )
    parsed = holdout.to_long(gaps)
    assert len(parsed.long) == 1 and parsed.notes
    with pytest.raises(holdout.HoldoutError, match="le fichier couvre 2016-05-23 → 2016-05-24"):
        holdout.to_long(gaps, since=date(2016, 6, 1))
    wide = pd.DataFrame({"id": ["A"], "d_1941": [1]})
    with pytest.raises(holdout.HoldoutError, match="--since 2016-05-22"):
        holdout.to_long(wide, since=date(2016, 5, 23))


def test_read_file_csv_and_parquet(tmp_path):
    frame = pd.DataFrame(
        {"id": ["A_1_TX_1"] * 2, "date": ["2016-05-23", "2016-05-24"], "sales": [1, 2]}
    )
    frame.to_csv(tmp_path / "h.csv", index=False)
    frame.to_csv(tmp_path / "h_semicolon.csv", index=False, sep=";")
    frame.to_parquet(tmp_path / "h.parquet")
    for name in ("h.csv", "h_semicolon.csv", "h.parquet"):
        parsed = holdout.to_long(holdout.read_file(tmp_path / name))
        assert parsed.long["value"].tolist() == [1.0, 2.0], name
    with pytest.raises(holdout.HoldoutError, match="introuvable"):
        holdout.read_file(tmp_path / "absent.csv")
    (tmp_path / "h.xlsx").write_text("x")
    with pytest.raises(holdout.HoldoutError, match="extension inconnue"):
        holdout.read_file(tmp_path / "h.xlsx")


# --- Calcul de la note --------------------------------------------------------------------


def _forecast(series_id: str, start: str, medians: list[float], spread: float) -> pd.DataFrame:
    """Trajectoire comme dans `forecasts` : niveaux en Float32, quantiles = médiane ± spread."""
    stamps = pd.date_range(start, periods=len(medians), freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "series_id": series_id,
            "step": range(1, len(medians) + 1),
            "ts": stamps,
            "median": medians,
            "quantile_levels": [np.asarray(LEVELS, dtype=np.float32)] * len(medians),
            "quantiles": [[m - spread, m, m + spread] for m in medians],
            "model_name": MODEL,
        }
    )


def _actuals(series_id: str, start: str, values: list[float]) -> pd.DataFrame:
    stamps = pd.date_range(start, periods=len(values), freq="D", tz="UTC")
    return pd.DataFrame({"series_id": series_id, "ts": stamps, "value": values})


def _row(scores: pd.DataFrame, series_id: str, model: str) -> pd.Series:
    match = scores[(scores["series_id"] == series_id) & (scores["model_name"] == model)]
    assert len(match) == 1
    return match.iloc[0]


def test_score_one_series_by_hand():
    # Historique de 3 semaines : l'écart à 7 jours vaut toujours 7, donc l'échelle du MASE vaut 7.
    history = {"A": np.arange(21, dtype=np.float64)}
    actual = [20.0, 22.0, 24.0, 26.0, 28.0, 30.0, 32.0, 34.0]
    median = [21.0, 22.0, 22.0, 26.0, 28.0, 30.0, 32.0, 30.0]  # erreurs −1, 0, 2, 0, 0, 0, 0, 4
    scores = holdout.score_frames(
        _forecast("A", "2016-05-23", median, spread=2.0),
        _actuals("A", "2016-05-23", actual),
        history,
    )
    model = _row(scores, "A", MODEL)
    assert model["n_points"] == 8
    assert model["mae"] == pytest.approx(7 / 8)
    assert model["mase"] == pytest.approx(7 / 8 / 7)
    # q10 = médiane − 2, q90 = médiane + 2 : seul le dernier jour (erreur 4) sort de l'intervalle.
    assert model["coverage_80"] == pytest.approx(7 / 8)
    # Perte pinball aux niveaux 0,1 / 0,5 / 0,9 : réel − quantile = erreur + 2 / erreur / erreur − 2.
    errors = np.array([-1.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.0, 4.0])
    pinball = sum(
        np.maximum(level * diff, (level - 1) * diff).sum()
        for level, diff in zip(LEVELS, (errors + 2, errors, errors - 2), strict=True)
    )
    assert model["wql"] == pytest.approx(2 * pinball / (3 * sum(actual)))

    # Naïf : la dernière semaine connue (14…20), répétée ; le 8e jour reprend 14.
    naive = _row(scores, "A", holdout.NAIVE)
    naive_path = np.array([14, 15, 16, 17, 18, 19, 20, 14], dtype=np.float64)
    assert naive["mae"] == pytest.approx(np.abs(np.array(actual) - naive_path).mean())
    assert naive["mase"] == pytest.approx(naive["mae"] / 7)
    assert np.isnan(naive["wql"]) and np.isnan(naive["coverage_80"])


def test_score_joins_on_series_and_day_and_averages_the_series():
    history = {"A": np.arange(21, dtype=np.float64), "B": np.arange(21, dtype=np.float64) * 2}
    forecasts = pd.concat(
        [
            _forecast("A", "2016-05-23", [10.0] * 4, spread=1.0),
            _forecast("B", "2016-05-23", [10.0] * 4, spread=1.0),
            _forecast("C", "2016-05-23", [10.0] * 4, spread=1.0),  # absente du holdout
        ],
        ignore_index=True,
    )
    actuals = pd.concat(
        [
            _actuals("A", "2016-05-23", [10.0, 12.0, 10.0, 10.0]),  # MAE 0,5
            _actuals("B", "2016-05-25", [13.0, 13.0, 99.0]),  # 2 jours communs (pas 3 et 4)
            _actuals("Z", "2016-05-23", [1.0] * 4),  # jamais prévue
        ],
        ignore_index=True,
    )
    scores = holdout.score_frames(forecasts, actuals, history)
    assert set(scores["series_id"]) == {"A", "B", holdout.OVERALL}
    assert _row(scores, "A", MODEL)["mae"] == pytest.approx(0.5)
    b = _row(scores, "B", MODEL)
    assert b["n_points"] == 2 and b["mae"] == pytest.approx(3.0)
    assert b["mase"] == pytest.approx(3.0 / 14)
    # Le naïf de B est aligné sur les pas 3 et 4 : valeurs 32 et 34 de la dernière semaine.
    assert _row(scores, "B", holdout.NAIVE)["mae"] == pytest.approx((19 + 21) / 2)
    overall = _row(scores, holdout.OVERALL, MODEL)
    assert overall["n_series"] == 2 and overall["n_points"] == 6
    assert overall["mae"] == pytest.approx((0.5 + 3.0) / 2)
    assert overall["mase"] == pytest.approx((0.5 / 7 + 3.0 / 14) / 2)


def test_score_keeps_going_on_flat_or_short_series():
    forecasts = pd.concat(
        [
            _forecast("FLAT", "2016-05-23", [0.0] * 3, spread=0.0),
            _forecast("SHORT", "2016-05-23", [2.0] * 3, spread=1.0),
            _forecast("OK", "2016-05-23", [2.0] * 3, spread=1.0),
        ],
        ignore_index=True,
    )
    actuals = pd.concat(
        [
            _actuals("FLAT", "2016-05-23", [0.0] * 3),
            _actuals("SHORT", "2016-05-23", [3.0] * 3),
            _actuals("OK", "2016-05-23", [3.0] * 3),
        ],
        ignore_index=True,
    )
    history = {"FLAT": np.zeros(21), "SHORT": np.array([1.0, 2.0]), "OK": np.arange(21.0)}
    scores = holdout.score_frames(forecasts, actuals, history)
    assert np.isnan(_row(scores, "FLAT", MODEL)["mase"])  # échelle nulle
    assert np.isnan(_row(scores, "SHORT", MODEL)["mase"])  # moins d'une semaine d'historique
    assert np.isnan(_row(scores, "SHORT", holdout.NAIVE)["mae"])
    overall = _row(scores, holdout.OVERALL, MODEL)
    assert overall["n_series"] == 3
    assert overall["mase"] == pytest.approx(1.0 / 7)  # seule OK a un MASE fini
    assert "ENSEMBLE" in holdout.format_scores(scores)
    assert "SHORT" in holdout.format_scores(scores, details=True)


def test_score_with_nothing_in_common_is_empty():
    scores = holdout.score_frames(
        _forecast("A", "2016-05-23", [1.0], spread=1.0), _actuals("B", "2016-05-23", [1.0]), {}
    )
    assert scores.empty
