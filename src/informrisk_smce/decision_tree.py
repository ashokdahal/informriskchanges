from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd

from .normalization import normalize_categorical, normalize_numeric
from .weights import normalize_weights


def _node_id(node: dict[str, Any], fallback: str) -> str:
    return str(node.get("id") or node.get("name") or fallback)


def _aggregate(series_list: list[pd.Series], weights: list[float], method: str) -> pd.Series:
    if method == "weighted_sum":
        out = series_list[0] * 0.0
        for s, w in zip(series_list, weights):
            out = out + (s * w)
        return out

    if method == "weighted_geometric_mean":
        eps = 1e-9
        out = series_list[0] * 0.0
        for s, w in zip(series_list, weights):
            out = out + (np.log(np.maximum(s, eps)) * w)
        return np.exp(out)

    if method == "max":
        return pd.concat(series_list, axis=1).max(axis=1)

    if method == "min":
        return pd.concat(series_list, axis=1).min(axis=1)

    raise ValueError(f"Unsupported aggregation method: {method}")


def evaluate_node(
    df: pd.DataFrame,
    node: dict[str, Any],
    collected: dict[str, pd.Series] | None = None,
    fallback_id: str = "node",
) -> pd.Series:
    """
    Evaluate one decision-tree node and return score series.
    """
    node_key = _node_id(node, fallback_id)

    if "children" in node and node["children"]:
        children = node["children"]
        child_scores = []
        child_weights = []
        for idx, child in enumerate(children):
            score = evaluate_node(
                df,
                child,
                collected=collected,
                fallback_id=f"{node_key}_{idx}",
            )
            child_scores.append(score)
            child_weights.append(float(child.get("weight", 1.0)))

        weights = normalize_weights(child_weights)
        method = str(node.get("aggregation", "weighted_sum")).lower()
        out = _aggregate(child_scores, weights, method)
    else:
        indicator = node.get("indicator", {})
        col = indicator.get("column")
        if not col:
            raise ValueError(f"Leaf node '{node_key}' must define indicator.column")
        if col not in df.columns:
            raise ValueError(f"Column '{col}' required by node '{node_key}' not found in input data.")

        kind = str(indicator.get("type", "numeric")).lower()
        if kind == "numeric":
            out = normalize_numeric(df[col], indicator.get("normalization", {}))
        elif kind == "categorical":
            out = normalize_categorical(df[col], indicator.get("categorical", {}))
        else:
            raise ValueError(f"Unsupported indicator type: {kind}")

    if collected is not None:
        collected[node_key] = out
    return out
