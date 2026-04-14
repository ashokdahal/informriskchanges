# INFORM-RISK Spatial Multi-Criteria Module

Python + JS/HTML module for INFORM-style spatial multi-criteria evaluation (SMCE), where:

- hazard/exposure is already computed and stored as a column,
- vulnerability and lack of coping capacity are calculated from a user-defined decision tree.

## What it does

- Reads a json or shapefile with census/exposure attributes.
- Computes:
  - `vulnerability_index`
  - `lack_of_coping_capacity_index`
  - final `inform_risk_index`
- Supports normalization curves for numeric indicators:
  - `linear`, `log`, `exp`, `gaussian`, `sigmoid`
- Supports categorical normalization:
  - direct score mapping (`explicit_scores`)
  - pairwise comparison (`pairwise`) for category-vs-category scoring
- Uses node weights (`1-100` style inputs, internally normalized at each tree level).
- Includes a default INFORM-like tree config that users can edit freely.
- Web UI provides a visual drag/drop tree builder (no direct JSON editing required).

## Project layout

- `src/informrisk_smce/`: Python engine and API
- `src/web/`: HTML + JS frontend
- `src/run_server.py`: app entry point

## Install

```bash
conda create -n informrisk python=3.12
conda activate informrisk

pip install -r requirements.txt
```

## Run web app

```bash
cd src
python run_server.py
```

Open: `http://127.0.0.1:8000`

## Run from CLI

```bash
PYTHONPATH=src python -m informrisk_smce.cli \
  --input /path/to/input.zip \
  --output /path/to/output.gpkg \
  --summary /path/to/summary.json
```

Optional config override:

```bash
PYTHONPATH=src python -m informrisk_smce.cli \
  --input /path/to/input.zip \
  --output /path/to/output.gpkg \
  --config /path/to/config.json
```

## Config model (high level)

- `hazard_exposure`: source column + normalization config.
- `vulnerability_tree`: weighted decision tree, leaves reference indicator columns.
- `lack_of_coping_capacity_tree`: same structure.
- `risk_aggregation`: combines hazard/exposure + computed dimensions.
- `outputs`: output column names.

Use `GET /api/default-config` to fetch a full editable starter config.
