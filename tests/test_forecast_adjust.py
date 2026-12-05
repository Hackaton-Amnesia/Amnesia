"""Tests des corrections optionnelles (sans base, sans réseau)."""

import numpy as np
import pytest

from hack.forecast import adjust

LEVELS = [0.01, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5,
          0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.99]  # fmt: skip
Z = np.array([-2.33, -1.64, -1.28, -1.04, -0.84, -0.67, -0.52, -0.39, -0.25, -0.13, 0.0,
              0.13, 0.25, 0.39, 0.52, 0.67, 0.84, 1.04, 1.28, 1.64, 2.33])  # fmt: skip


def _gaussian_quantiles(n: int, center: float, sigma: float) -> np.ndarray:
    return np.full((n, len(Z)), center) + sigma * Z[None, :]


def test_switches_off_by_default(monkeypatch):
    monkeypatch.delenv("HACK_NAIVE_FALLBACK", raising=False)
    monkeypatch.delenv("HACK_CALIBRATE", raising=False)
    assert adjust.naive_fallback_enabled() is False
    assert adjust.calibrate_enabled() is False
    monkeypatch.setenv("HACK_NAIVE_FALLBACK", "1")
    monkeypatch.setenv("HACK_CALIBRATE", "1")
    assert adjust.naive_fallback_enabled() is True
    assert adjust.calibrate_enabled() is True


def test_naive_wins_only_when_lower():
    assert adjust.naive_wins(1.2, 0.9)
    assert not adjust.naive_wins(0.9, 1.2)
    assert not adjust.naive_wins(1.0, 1.0)
    assert not adjust.naive_wins(float("nan"), 0.5)


def test_naive_fallback_shifts_and_floors():
    med = np.full(28, 5.0)
    q = _gaussian_quantiles(28, 5.0, 2.0)
    history = np.array([0, 0, 1, 10, 3, 0, 8, 1, 0, 2, 9, 4, 0, 7], dtype=float)
    new_q, new_med = adjust.naive_fallback(q, med, history, 7)
    np.testing.assert_allclose(new_med, np.resize(history[-7:], 28))
    assert (new_q >= 0).all()
    assert (np.diff(new_q, axis=1) >= 0).all()
    np.testing.assert_allclose(new_q[:, 10], new_med)
    # écart conservé là où le plancher ne joue pas
    np.testing.assert_allclose(new_q[3, 18] - new_q[3, 10], q[3, 18] - q[3, 10])


def _calib_k(sigma_model: float) -> float:
    rng = np.random.default_rng(0)
    actuals, quants = [], []
    for _ in range(10):
        actuals.append(50.0 + rng.normal(0, 5.0, 28))
        quants.append(_gaussian_quantiles(28, 50.0, sigma_model))
    return adjust.calibration_factor(actuals, quants, LEVELS)


def test_calibration_too_narrow_gives_k_above_one():
    assert _calib_k(2.0) > 1.5


def test_calibration_too_wide_gives_k_below_one():
    assert _calib_k(10.0) < 0.75


def test_calibration_calibrated_gives_k_near_one():
    assert _calib_k(5.0) == pytest.approx(1.0, abs=0.15)


def test_scale_keeps_median_and_floor():
    q = _gaussian_quantiles(28, 3.0, 2.0)
    out = adjust.scale_quantiles(q, LEVELS.index(0.5), 2.0)
    np.testing.assert_allclose(out[:, 10], q[:, 10])
    assert (out >= 0).all()
    assert (np.diff(out, axis=1) >= 0).all()


def test_calibration_by_category_skips_small():
    rng = np.random.default_rng(1)
    cats = ["FOODS"] * 6 + ["HOBBIES"] * 3
    actuals = [50 + rng.normal(0, 5, 28) for _ in cats]
    quants = [_gaussian_quantiles(28, 50.0, 2.0) for _ in cats]
    out = adjust.calibration_by_category(cats, actuals, quants, LEVELS)
    assert set(out) == {"FOODS"}
    assert out["FOODS"] > 1.0
