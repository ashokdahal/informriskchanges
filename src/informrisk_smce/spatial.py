from __future__ import annotations

import copy
import json
import tempfile
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd

from .decision_tree import evaluate_node
from .defaults import default_smce_config
from .normalization import normalize_numeric
from .weights import normalize_weights


def _default_risk_categories(out_min: float, out_max: float) -> list[dict[str, float | str]]:
    span = out_max - out_min
    if np.isclose(span, 0.0):
        span = 1.0
    q1 = out_min + span * 0.2
    q2 = out_min + span * 0.4
    q3 = out_min + span * 0.6
    q4 = out_min + span * 0.8
    return [
        {"label": "Very Low", "min": out_min, "max": q1},
        {"label": "Low", "min": q1, "max": q2},
        {"label": "Medium", "min": q2, "max": q3},
        {"label": "High", "min": q3, "max": q4},
        {"label": "Very High", "min": q4, "max": out_max},
    ]


def _rescale_value(value: float, old_min: float, old_max: float, new_min: float, new_max: float) -> float:
    if np.isclose(old_max, old_min):
        return float(new_min + (new_max - new_min) / 2.0)
    t = (float(value) - old_min) / (old_max - old_min)
    return float(new_min + (new_max - new_min) * t)


def _apply_global_range_to_node(node: dict[str, Any], out_min: float, out_max: float) -> None:
    if not node:
        return
    children = node.get("children")
    if isinstance(children, list) and children:
        for child in children:
            _apply_global_range_to_node(child, out_min, out_max)
        return

    indicator = node.get("indicator", {})
    kind = str(indicator.get("type", "numeric")).lower()
    if kind == "numeric":
        norm = indicator.setdefault("normalization", {})
        norm["out_min"] = out_min
        norm["out_max"] = out_max
        return

    if kind == "categorical":
        cat = indicator.setdefault("categorical", {})
        prev_min = float(cat.get("out_min", out_min))
        prev_max = float(cat.get("out_max", out_max))
        if str(cat.get("mode", "explicit_scores")).lower() == "explicit_scores":
            raw_scores = cat.get("scores", {})
            cat["scores"] = {
                str(key): _rescale_value(float(value), prev_min, prev_max, out_min, out_max)
                for key, value in raw_scores.items()
            }
            if "default_score" in cat:
                cat["default_score"] = _rescale_value(float(cat["default_score"]), prev_min, prev_max, out_min, out_max)
        cat["out_min"] = out_min
        cat["out_max"] = out_max


def _normalize_scoring_config(cfg: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    next_cfg = copy.deepcopy(cfg)
    scoring = next_cfg.setdefault("scoring", {})
    out_min = float(scoring.get("out_min", 1.0))
    out_max = float(scoring.get("out_max", 5.0))
    if np.isclose(out_min, out_max):
        raise ValueError("scoring.out_min and scoring.out_max must be different.")

    hazard_cfg = next_cfg.get("hazard_exposure")
    if isinstance(hazard_cfg, dict):
        hazard_norm = hazard_cfg.setdefault("normalization", {})
        hazard_norm["out_min"] = out_min
        hazard_norm["out_max"] = out_max

    for tree_key in ("vulnerability_tree", "lack_of_coping_capacity_tree"):
        tree = next_cfg.get(tree_key)
        if isinstance(tree, dict):
            _apply_global_range_to_node(tree, out_min, out_max)

    raw_categories = scoring.get("categories") or _default_risk_categories(out_min, out_max)
    categories = []
    for idx, item in enumerate(raw_categories):
        categories.append(
            {
                "label": str(item.get("label") or f"Risk Category {idx + 1}"),
                "min": float(item.get("min", out_min)),
                "max": float(item.get("max", out_max)),
            }
        )
    scoring["out_min"] = out_min
    scoring["out_max"] = out_max
    scoring["categories"] = categories
    return next_cfg, scoring


def _categorize_series(series: pd.Series, categories: list[dict[str, Any]]) -> pd.Series:
    labels = pd.Series(["Uncategorized"] * len(series), index=series.index, dtype=object)
    remaining = pd.Series([True] * len(series), index=series.index)
    for idx, item in enumerate(categories):
        lower = float(item["min"])
        upper = float(item["max"])
        label = str(item["label"])
        mask = remaining & series.ge(lower)
        mask = mask & (series.le(upper) if idx == len(categories) - 1 else series.lt(upper))
        labels.loc[mask] = label
        remaining = remaining & (~mask)
    return labels


def load_spatial(path: str | Path) -> gpd.GeoDataFrame:
    path = Path(path)
    if path.suffix.lower() == ".zip":
        return gpd.read_file(path)
    return gpd.read_file(path)


def _aggregate_components(values: list[pd.Series], weights: list[float], method: str) -> pd.Series:
    if method == "weighted_sum":
        out = values[0] * 0.0
        for s, w in zip(values, weights):
            out = out + (s * w)
        return out

    if method == "weighted_geometric_mean":
        eps = 1e-9
        out = values[0] * 0.0
        for s, w in zip(values, weights):
            out = out + (np.log(np.maximum(s, eps)) * w)
        return np.exp(out)

    raise ValueError(f"Unsupported risk aggregation method: {method}")


def _component_from_source(
    gdf: gpd.GeoDataFrame,
    source: str,
    hazard_series: pd.Series | None,
    computed: dict[str, pd.Series],
) -> pd.Series:
    if source == "hazard_exposure":
        if hazard_series is None:
            raise ValueError("Risk input source 'hazard_exposure' requires hazard_exposure config + column.")
        return hazard_series
    if source.startswith("computed:"):
        key = source.split(":", 1)[1]
        if key not in computed:
            raise ValueError(f"Unknown computed source: {source}")
        return computed[key]
    if source.startswith("column:"):
        col = source.split(":", 1)[1]
        if col not in gdf.columns:
            raise ValueError(f"Column source '{col}' not found in data.")
        return gdf[col].astype(float)
    raise ValueError(f"Unsupported risk source: {source}")


def compute_inform_indices(gdf: gpd.GeoDataFrame, config: dict[str, Any] | None = None) -> tuple[gpd.GeoDataFrame, dict[str, Any]]:
    """
    Compute INFORM-style Vulnerability, Lack of Coping Capacity, and Risk index.
    """
    cfg, scoring_cfg = _normalize_scoring_config(config or default_smce_config())
    out_cfg = cfg.get("outputs", {})
    output_cols = {
        "hazard_exposure_index": out_cfg.get("hazard_exposure_index", "hazard_exposure_index_norm"),
        "vulnerability_index": out_cfg.get("vulnerability_index", "vulnerability_index"),
        "lack_of_coping_capacity_index": out_cfg.get("lack_of_coping_capacity_index", "lack_of_coping_capacity_index"),
        "risk_index": out_cfg.get("risk_index", "inform_risk_index"),
        "risk_category": out_cfg.get("risk_category", "inform_risk_category"),
    }

    result = gdf.copy()
    collected: dict[str, pd.Series] = {}

    risk_cfg = cfg.get("risk_aggregation", {})
    risk_method = str(risk_cfg.get("method", "weighted_geometric_mean")).lower()
    if risk_method == "weighted_geometric_mean" and float(scoring_cfg.get("out_min", 1.0)) < 0:
        raise ValueError("scoring.out_min must be 0 or higher when using weighted_geometric_mean.")
    risk_inputs = risk_cfg.get("inputs", [])
    if not risk_inputs:
        raise ValueError("risk_aggregation.inputs is required.")

    sources = {str(item.get("source", "")) for item in risk_inputs}

    hazard_score: pd.Series | None = None
    if "hazard_exposure" in sources:
        hazard_cfg = cfg.get("hazard_exposure") or {}
        hazard_col = hazard_cfg.get("column")
        if not hazard_col or hazard_col not in result.columns:
            raise ValueError(f"Missing hazard/exposure column '{hazard_col}' in data.")
        hazard_score = normalize_numeric(result[hazard_col], hazard_cfg.get("normalization", {}))
        result[output_cols["hazard_exposure_index"]] = hazard_score

    computed_alias: dict[str, pd.Series] = {}
    vuln_score: pd.Series | None = None
    if "computed:vulnerability_index" in sources:
        vuln_tree = cfg.get("vulnerability_tree")
        if not vuln_tree:
            raise ValueError("Risk uses computed:vulnerability_index but configuration has no vulnerability_tree.")
        vuln_score = evaluate_node(result, vuln_tree, collected=collected, fallback_id="vulnerability")
        computed_alias["vulnerability_index"] = vuln_score
        result[output_cols["vulnerability_index"]] = vuln_score

    lcc_score: pd.Series | None = None
    if "computed:lack_of_coping_capacity_index" in sources:
        lcc_tree = cfg.get("lack_of_coping_capacity_tree")
        if not lcc_tree:
            raise ValueError("Risk uses computed:lack_of_coping_capacity_index but configuration has no lack_of_coping_capacity_tree.")
        lcc_score = evaluate_node(result, lcc_tree, collected=collected, fallback_id="lack_of_coping_capacity")
        computed_alias["lack_of_coping_capacity_index"] = lcc_score
        result[output_cols["lack_of_coping_capacity_index"]] = lcc_score

    component_values: list[pd.Series] = []
    component_weights: list[float] = []
    for item in risk_inputs:
        source = str(item.get("source", ""))
        component_values.append(
            _component_from_source(
                result,
                source=source,
                hazard_series=hazard_score,
                computed=computed_alias,
            )
        )
        component_weights.append(float(item.get("weight", 1.0)))

    risk_weights = normalize_weights(component_weights)
    risk_index = _aggregate_components(component_values, risk_weights, risk_method)
    result[output_cols["risk_index"]] = risk_index
    risk_categories = scoring_cfg.get("categories") or _default_risk_categories(
        float(scoring_cfg.get("out_min", 1.0)), float(scoring_cfg.get("out_max", 5.0))
    )
    result[output_cols["risk_category"]] = _categorize_series(risk_index, risk_categories)

    stats = {}
    outputs: dict[str, str] = {"risk_index": output_cols["risk_index"], "risk_category": output_cols["risk_category"]}
    if hazard_score is not None:
        outputs["hazard_exposure_index"] = output_cols["hazard_exposure_index"]
    if vuln_score is not None:
        outputs["vulnerability_index"] = output_cols["vulnerability_index"]
    if lcc_score is not None:
        outputs["lack_of_coping_capacity_index"] = output_cols["lack_of_coping_capacity_index"]

    for key, col in outputs.items():
        if key == "risk_category":
            continue
        s = result[col]
        stats[key] = {
            "column": col,
            "min": float(s.min()),
            "max": float(s.max()),
            "mean": float(s.mean()),
        }

    counts = result[output_cols["risk_category"]].value_counts(dropna=False).to_dict()
    ordered_counts = {str(item["label"]): int(counts.get(str(item["label"]), 0)) for item in risk_categories}
    if counts.get("Uncategorized"):
        ordered_counts["Uncategorized"] = int(counts["Uncategorized"])

    return result, {
        "outputs": outputs,
        "stats": stats,
        "risk_categories": {
            "column": output_cols["risk_category"],
            "bands": risk_categories,
            "counts": ordered_counts,
        },
    }


def load_config(config_path: str | Path) -> dict[str, Any]:
    with open(config_path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_config(config: dict[str, Any], path: str | Path) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(config, f, indent=2)


def unzip_and_load(shapefile_zip_bytes: bytes) -> gpd.GeoDataFrame:
    with tempfile.TemporaryDirectory() as tmp_dir:
        zip_path = Path(tmp_dir) / "input.zip"
        zip_path.write_bytes(shapefile_zip_bytes)
        return gpd.read_file(zip_path)
