from __future__ import annotations


def _numeric_indicator(
    column: str,
    direction: str = "high_worse",
    method: str = "linear",
    min_v: float | None = None,
    max_v: float | None = None,
) -> dict:
    norm = {"method": method, "direction": direction, "out_min": 1, "out_max": 5}
    if min_v is not None:
        norm["min"] = min_v
    if max_v is not None:
        norm["max"] = max_v
    return {"type": "numeric", "column": column, "normalization": norm}


def default_smce_config() -> dict:
    """
    INFORM-style defaults for:
    - Vulnerability
    - Lack of Coping Capacity
    Hazard + Exposure is assumed precomputed in one column.
    """
    return {
        "meta": {"name": "INFORM-style SMCE", "version": "0.1.0"},
        "scoring": {
            "out_min": 1,
            "out_max": 5,
            "categories": [
                {"label": "Very Low", "min": 1, "max": 1.8},
                {"label": "Low", "min": 1.8, "max": 2.6},
                {"label": "Medium", "min": 2.6, "max": 3.4},
                {"label": "High", "min": 3.4, "max": 4.2},
                {"label": "Very High", "min": 4.2, "max": 5},
            ],
        },
        "hazard_exposure": {
            "column": "hazard_exposure_index",
            "normalization": {"method": "linear", "direction": "high_worse", "min": 0, "max": 100, "out_min": 1, "out_max": 5},
        },
        "vulnerability_tree": {
            "id": "vulnerability_index",
            "name": "Vulnerability",
            "aggregation": "weighted_sum",
            "children": [
                {
                    "id": "socioeconomic_vulnerability",
                    "name": "Socioeconomic Vulnerability",
                    "weight": 55,
                    "aggregation": "weighted_sum",
                    "children": [
                        {"id": "poverty_rate", "name": "Poverty Rate", "weight": 40, "indicator": _numeric_indicator("poverty_rate", "high_worse", "linear", 0, 100)},
                        {"id": "income_inequality", "name": "Income Inequality", "weight": 30, "indicator": _numeric_indicator("income_inequality", "high_worse", "linear", 0, 100)},
                        {"id": "unemployment_rate", "name": "Unemployment Rate", "weight": 30, "indicator": _numeric_indicator("unemployment_rate", "high_worse", "linear", 0, 100)},
                    ],
                },
                {
                    "id": "vulnerable_groups",
                    "name": "Vulnerable Groups",
                    "weight": 45,
                    "aggregation": "weighted_sum",
                    "children": [
                        {"id": "children_pct", "name": "Children %", "weight": 35, "indicator": _numeric_indicator("children_pct", "high_worse", "linear", 0, 100)},
                        {"id": "elderly_pct", "name": "Elderly %", "weight": 35, "indicator": _numeric_indicator("elderly_pct", "high_worse", "linear", 0, 100)},
                        {"id": "disability_pct", "name": "Disability %", "weight": 30, "indicator": _numeric_indicator("disability_pct", "high_worse", "linear", 0, 100)},
                    ],
                },
            ],
        },
        "lack_of_coping_capacity_tree": {
            "id": "lack_of_coping_capacity_index",
            "name": "Lack of Coping Capacity",
            "aggregation": "weighted_sum",
            "children": [
                {
                    "id": "institutional_capacity",
                    "name": "Institutional Capacity",
                    "weight": 50,
                    "aggregation": "weighted_sum",
                    "children": [
                        {"id": "governance_quality", "name": "Governance Quality", "weight": 40, "indicator": _numeric_indicator("governance_quality", "low_worse", "linear", 0, 100)},
                        {"id": "preparedness_score", "name": "Preparedness Score", "weight": 30, "indicator": _numeric_indicator("preparedness_score", "low_worse", "linear", 0, 100)},
                        {"id": "health_coverage", "name": "Health Coverage", "weight": 30, "indicator": _numeric_indicator("health_coverage", "low_worse", "linear", 0, 100)},
                    ],
                },
                {
                    "id": "infrastructure_capacity",
                    "name": "Infrastructure Capacity",
                    "weight": 50,
                    "aggregation": "weighted_sum",
                    "children": [
                        {"id": "hospital_access", "name": "Hospital Access", "weight": 35, "indicator": _numeric_indicator("hospital_access", "low_worse", "linear", 0, 100)},
                        {"id": "road_density", "name": "Road Density", "weight": 35, "indicator": _numeric_indicator("road_density", "low_worse", "linear", 0, 100)},
                        {"id": "communication_coverage", "name": "Communication Coverage", "weight": 30, "indicator": _numeric_indicator("communication_coverage", "low_worse", "linear", 0, 100)},
                    ],
                },
            ],
        },
        "risk_aggregation": {
            "method": "weighted_geometric_mean",
            "inputs": [
                {"name": "hazard_exposure", "source": "hazard_exposure", "weight": 34},
                {"name": "vulnerability", "source": "computed:vulnerability_index", "weight": 33},
                {"name": "lack_of_coping_capacity", "source": "computed:lack_of_coping_capacity_index", "weight": 33},
            ],
        },
        "outputs": {
            "hazard_exposure_index": "hazard_exposure_index_norm",
            "vulnerability_index": "vulnerability_index",
            "lack_of_coping_capacity_index": "lack_of_coping_capacity_index",
            "risk_index": "inform_risk_index",
            "risk_category": "inform_risk_category",
        },
    }
