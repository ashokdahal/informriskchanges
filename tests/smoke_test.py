from __future__ import annotations

import sys
from pathlib import Path

import geopandas as gpd
import pandas as pd
from shapely.geometry import Point

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from informrisk_smce.defaults import default_smce_config
from informrisk_smce.spatial import compute_inform_indices


def run_smoke_test() -> None:
    df = pd.DataFrame(
        {
            "admin_id": [1, 2, 3],
            "hazard_exposure_index": [20, 60, 90],
            "poverty_rate": [10, 40, 80],
            "income_inequality": [25, 45, 70],
            "unemployment_rate": [8, 15, 28],
            "children_pct": [21, 30, 35],
            "elderly_pct": [9, 13, 20],
            "disability_pct": [4, 8, 15],
            "governance_quality": [75, 55, 30],
            "preparedness_score": [80, 50, 25],
            "health_coverage": [88, 60, 35],
            "hospital_access": [70, 40, 20],
            "road_density": [85, 55, 30],
            "communication_coverage": [90, 62, 45],
        }
    )
    gdf = gpd.GeoDataFrame(df, geometry=[Point(0, 0), Point(1, 1), Point(2, 2)], crs="EPSG:4326")

    config = default_smce_config()
    out, summary = compute_inform_indices(gdf, config=config)

    expected_cols = {
        "hazard_exposure_index_norm",
        "vulnerability_index",
        "lack_of_coping_capacity_index",
        "inform_risk_index",
        "inform_risk_category",
    }
    missing = expected_cols - set(out.columns)
    if missing:
        raise RuntimeError(f"Missing expected columns: {missing}")

    if not summary.get("stats"):
        raise RuntimeError("Summary stats were not produced.")

    if not summary.get("risk_categories", {}).get("counts"):
        raise RuntimeError("Risk category summary was not produced.")

    if out["inform_risk_index"].isna().any():
        raise RuntimeError("Risk index contains NaN values.")

    print("Smoke test passed.")


if __name__ == "__main__":
    run_smoke_test()
