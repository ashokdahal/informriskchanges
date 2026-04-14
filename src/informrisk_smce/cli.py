from __future__ import annotations

import argparse
import json
from pathlib import Path

from .defaults import default_smce_config
from .spatial import compute_inform_indices, load_config, load_spatial


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="INFORM-style SMCE calculator")
    parser.add_argument("--input", required=True, help="Input shapefile path (.shp or .zip)")
    parser.add_argument("--output", required=True, help="Output file path (.gpkg/.geojson/.shp)")
    parser.add_argument("--config", help="Config JSON path. If omitted, INFORM defaults are used.")
    parser.add_argument("--summary", help="Optional path to write summary JSON.")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    config = load_config(args.config) if args.config else default_smce_config()

    gdf = load_spatial(args.input)
    result, summary = compute_inform_indices(gdf, config=config)
    result.to_file(args.output)

    if args.summary:
        Path(args.summary).write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
