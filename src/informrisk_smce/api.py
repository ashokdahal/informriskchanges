from __future__ import annotations

import json
from pathlib import Path
from tempfile import NamedTemporaryFile

from flask import Flask, jsonify, render_template, request

from .defaults import default_smce_config
from .spatial import compute_inform_indices, load_spatial


def create_app() -> Flask:
    web_root = Path(__file__).resolve().parents[1] / "web"
    app = Flask(
        __name__,
        template_folder=str(web_root / "templates"),
        static_folder=str(web_root / "static"),
    )

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/api/default-config")
    def default_config():
        return jsonify(default_smce_config())

    @app.post("/api/compute")
    def compute():
        uploaded = request.files.get("file")
        use_demo = str(request.form.get("use_demo", "false")).lower() == "true"
        if uploaded is None or uploaded.filename == "":
            if not use_demo:
                return jsonify({"error": "Upload a vector file (.zip/.geojson/.json) or enable demo data."}), 400
            demo_path = web_root / "static" / "demo.geojson"
            gdf = load_spatial(demo_path)
        else:
            suffix = Path(uploaded.filename).suffix or ".zip"
            with NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
                tmp.write(uploaded.read())
                tmp.flush()
                gdf = load_spatial(tmp.name)

        raw_config = request.form.get("config_json", "")
        try:
            config = json.loads(raw_config) if raw_config else default_smce_config()
        except json.JSONDecodeError as exc:
            return jsonify({"error": f"Invalid config_json: {exc}"}), 400

        try:
            result, summary = compute_inform_indices(gdf, config=config)
        except Exception as exc:  # pragma: no cover - returned to UI for user fix
            return jsonify({"error": str(exc)}), 400

        include_geojson = str(request.form.get("include_geojson", "false")).lower() == "true"

        preview_cols = [summary["outputs"][k] for k in summary["outputs"]]
        keep_cols = [c for c in ["id", "name", "admin_id", "admin_name"] if c in result.columns]
        preview = result[keep_cols + preview_cols].head(200).fillna("").to_dict(orient="records")

        payload = {"summary": summary, "preview": preview}
        if include_geojson:
            payload["geojson"] = json.loads(result.to_json())
        return jsonify(payload)

    return app


app = create_app()
