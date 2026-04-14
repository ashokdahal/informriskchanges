from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd


def _clamp01(values: pd.Series) -> pd.Series:
    return values.clip(lower=0.0, upper=1.0)


def _safe_minmax(series: pd.Series, cfg: dict[str, Any]) -> tuple[float, float]:
    min_v = cfg.get("min")
    max_v = cfg.get("max")
    if min_v is None:
        min_v = float(series.min())
    if max_v is None:
        max_v = float(series.max())
    if np.isclose(max_v, min_v):
        max_v = min_v + 1e-9
    return float(min_v), float(max_v)


def normalize_numeric(series: pd.Series, cfg: dict[str, Any]) -> pd.Series:
    """
    Normalize numeric values into a 1-100 style score.

    Supported curve methods:
    - linear
    - log
    - exp
    - gaussian
    - sigmoid
    """
    if series.empty:
        return series

    out_min = float(cfg.get("out_min", 1.0))
    out_max = float(cfg.get("out_max", 100.0))
    method = str(cfg.get("method", "linear")).lower()
    direction = str(cfg.get("direction", "high_worse")).lower()

    min_v, max_v = _safe_minmax(series, cfg)
    z = (series.astype(float) - min_v) / (max_v - min_v)
    z = _clamp01(z)

    if direction == "low_worse":
        z = 1.0 - z

    if method == "linear":
        t = z
    elif method == "log":
        alpha = float(cfg.get("alpha", 9.0))
        t = np.log1p(alpha * z) / np.log1p(alpha)
    elif method == "exp":
        alpha = float(cfg.get("alpha", 4.0))
        t = (np.exp(alpha * z) - 1.0) / (np.exp(alpha) - 1.0)
    elif method == "gaussian":
        mu = float(cfg.get("mu", 0.5))
        sigma = float(cfg.get("sigma", 0.2))
        sigma = max(sigma, 1e-6)
        t = np.exp(-0.5 * ((z - mu) / sigma) ** 2)
        # Re-map gaussian output to 0..1 over current series for predictable scaling.
        t = (t - t.min()) / (t.max() - t.min() + 1e-9)
    elif method == "sigmoid":
        k = float(cfg.get("k", 10.0))
        x0 = float(cfg.get("x0", 0.5))
        t = 1.0 / (1.0 + np.exp(-k * (z - x0)))
    else:
        raise ValueError(f"Unsupported normalization method: {method}")

    return out_min + (out_max - out_min) * t


def _pairwise_scores(pairwise_cfg: dict[str, Any], out_min: float, out_max: float) -> dict[str, float]:
    categories = [str(c) for c in pairwise_cfg.get("categories", [])]
    if not categories:
        raise ValueError("Pairwise categorical normalization requires 'categories'.")

    idx = {c: i for i, c in enumerate(categories)}
    n = len(categories)
    matrix = np.ones((n, n), dtype=float)

    for item in pairwise_cfg.get("comparisons", []):
        if len(item) != 3:
            raise ValueError("Each pairwise comparison must have [cat_a, cat_b, preference].")
        a, b, pref = str(item[0]), str(item[1]), float(item[2])
        if pref <= 0:
            raise ValueError("Pairwise preference must be > 0.")
        if a not in idx or b not in idx:
            raise ValueError(f"Unknown category in pairwise comparison: {a}, {b}")
        i, j = idx[a], idx[b]
        matrix[i, j] = pref
        matrix[j, i] = 1.0 / pref

    geom = np.prod(matrix, axis=1) ** (1.0 / n)
    priorities = geom / (geom.sum() + 1e-9)

    p_min, p_max = float(priorities.min()), float(priorities.max())
    if np.isclose(p_max, p_min):
        scaled = np.full_like(priorities, fill_value=(out_min + out_max) / 2.0)
    else:
        scaled = out_min + (out_max - out_min) * ((priorities - p_min) / (p_max - p_min))

    return {categories[i]: float(scaled[i]) for i in range(n)}


def normalize_categorical(series: pd.Series, cfg: dict[str, Any]) -> pd.Series:
    """
    Normalize categorical fields with either explicit scores or pairwise comparisons.
    """
    mode = str(cfg.get("mode", "explicit_scores")).lower()
    out_min = float(cfg.get("out_min", 1.0))
    out_max = float(cfg.get("out_max", 100.0))

    if mode == "explicit_scores":
        raw_scores = cfg.get("scores", {})
        scores = {str(k): float(v) for k, v in raw_scores.items()}
        categories = [str(c) for c in cfg.get("categories", []) if str(c).strip() != ""]
        if not scores and categories:
            scores = {category: out_min for category in categories}
        if not scores:
            raise ValueError("Categorical explicit_scores mode requires 'scores'.")
        default_score = float(cfg.get("default_score", out_min))
        return series.astype(str).map(scores).fillna(default_score)

    if mode == "pairwise":
        scores = _pairwise_scores(cfg, out_min=out_min, out_max=out_max)
        return series.astype(str).map(scores).fillna(float(cfg.get("default_score", out_min)))

    raise ValueError(f"Unsupported categorical normalization mode: {mode}")
