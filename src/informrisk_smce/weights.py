from __future__ import annotations


def normalize_weights(raw_weights: list[float]) -> list[float]:
    cleaned = [max(0.0, float(w)) for w in raw_weights]
    total = sum(cleaned)
    if total <= 0:
        raise ValueError("At least one positive weight is required.")
    return [w / total for w in cleaned]
