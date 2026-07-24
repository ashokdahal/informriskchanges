const shapeFileEl = document.getElementById("shapeFile");
const includeGeojsonEl = document.getElementById("includeGeojson");
const useDemoEl = document.getElementById("useDemoData");
const runBtn = document.getElementById("runBtn");
const loadDefaultBtn = document.getElementById("loadDefaultBtn");
const messagesEl = document.getElementById("messages");
const summaryEl = document.getElementById("summary");
const previewEl = document.getElementById("preview");
const downloadBtn = document.getElementById("downloadBtn");
const downloadResultsBtn = document.getElementById("downloadResultsBtn");
const informTreeVizEl = document.getElementById("informTreeViz");
const treePanelEl = document.getElementById("treePanel");
const globalControlsEl = document.getElementById("globalControls");
const editInputsBtn = document.getElementById("editInputsBtn");
const nodeModalEl = document.getElementById("nodeModal");
const nodeModalTitleEl = document.getElementById("nodeModalTitle");
const nodeModalBodyEl = document.getElementById("nodeModalBody");
const nodeModalCloseEl = document.getElementById("nodeModalClose");
const nodeModalDeleteEl = document.getElementById("nodeModalDelete");
const scoringModalEl = document.getElementById("scoringModal");
const scoringModalTitleEl = document.getElementById("scoringModalTitle");
const scoringModalBodyEl = document.getElementById("scoringModalBody");
const scoringModalCloseEl = document.getElementById("scoringModalClose");
const splitLayoutEl = document.getElementById("splitLayout");
const splitterEl = document.getElementById("splitter");
const resultsPanelEl = document.getElementById("resultsPanel");
const toastEl = document.getElementById("toast");

let geojsonCache = null;
let mapInstance = null;
let mapLayer = null;
let toastTimer = null;
const state = {
  config: null,
  uidCounter: 1,
  dragUid: null,
  treeUi: {},
  uiNodes: {},
  scoringModalView: null,
};
const TREE_KEYS = ["vulnerability_tree", "lack_of_coping_capacity_tree"];
const UI_UIDS = {
  hazard: "hazard_exposure_node",
  riskRoot: "inform_risk_root",
  missingVulnerability: "missing_vulnerability_tree",
  missingLcc: "missing_lcc_tree",
};

function setMessage(msg) {
  messagesEl.textContent = msg;
}

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;");
}

function deepClone(obj) {
  if (window.structuredClone) return window.structuredClone(obj);
  return JSON.parse(JSON.stringify(obj));
}

function nextUid() {
  const uid = `n_${state.uidCounter}`;
  state.uidCounter += 1;
  return uid;
}

function rescaleBetweenRanges(value, oldMin, oldMax, nextMin, nextMax) {
  const num = Number(value);
  if (!Number.isFinite(num)) return num;
  if (!Number.isFinite(oldMin) || !Number.isFinite(oldMax) || Math.abs(oldMax - oldMin) < 1e-9) {
    return nextMin + (nextMax - nextMin) / 2;
  }
  const t = (num - oldMin) / (oldMax - oldMin);
  return nextMin + (nextMax - nextMin) * t;
}

function buildDefaultRiskCategories(outMin = 1, outMax = 5) {
  const min = Number.isFinite(Number(outMin)) ? Number(outMin) : 1;
  const max = Number.isFinite(Number(outMax)) ? Number(outMax) : 5;
  const span = Math.abs(max - min) < 1e-9 ? 1 : max - min;
  const q1 = min + span * 0.2;
  const q2 = min + span * 0.4;
  const q3 = min + span * 0.6;
  const q4 = min + span * 0.8;
  return [
    { label: "Very Low", min, max: q1 },
    { label: "Low", min: q1, max: q2 },
    { label: "Medium", min: q2, max: q3 },
    { label: "High", min: q3, max: q4 },
    { label: "Very High", min: q4, max },
  ];
}

function ensureScoringSchema(cfg) {
  const hazardNorm = cfg?.hazard_exposure?.normalization || {};
  const inferredMin = Number.isFinite(Number(cfg?.scoring?.out_min))
    ? Number(cfg.scoring.out_min)
    : Number.isFinite(Number(hazardNorm.out_min))
    ? Number(hazardNorm.out_min)
    : 1;
  const inferredMax = Number.isFinite(Number(cfg?.scoring?.out_max))
    ? Number(cfg.scoring.out_max)
    : Number.isFinite(Number(hazardNorm.out_max))
    ? Number(hazardNorm.out_max)
    : 5;

  cfg.scoring = cfg.scoring || {};
  cfg.scoring.out_min = inferredMin;
  cfg.scoring.out_max = inferredMax === inferredMin ? inferredMin + 1 : inferredMax;
  cfg.scoring.categories = Array.isArray(cfg.scoring.categories) && cfg.scoring.categories.length
    ? cfg.scoring.categories.map((category, idx) => ({
        label: String(category?.label || `Risk Category ${idx + 1}`),
        min: Number.isFinite(Number(category?.min)) ? Number(category.min) : inferredMin,
        max: Number.isFinite(Number(category?.max)) ? Number(category.max) : inferredMax,
      }))
    : buildDefaultRiskCategories(cfg.scoring.out_min, cfg.scoring.out_max);
}

function getGlobalScoreRange() {
  const outMin = Number.isFinite(Number(state.config?.scoring?.out_min)) ? Number(state.config.scoring.out_min) : 1;
  const outMax = Number.isFinite(Number(state.config?.scoring?.out_max)) ? Number(state.config.scoring.out_max) : 5;
  return { outMin, outMax };
}

function applyGlobalRangeToNode(node, oldMin, oldMax, nextMin, nextMax) {
  if (!node) return;
  if (Array.isArray(node.children)) {
    node.children.forEach((child) => applyGlobalRangeToNode(child, oldMin, oldMax, nextMin, nextMax));
    return;
  }
  const indicator = node.indicator || {};
  if (indicator.type === "numeric" && indicator.normalization) {
    indicator.normalization.out_min = nextMin;
    indicator.normalization.out_max = nextMax;
    return;
  }
  if (indicator.type === "categorical" && indicator.categorical) {
    const cat = indicator.categorical;
    const currentOutMin = Number.isFinite(Number(cat.out_min)) ? Number(cat.out_min) : oldMin;
    const currentOutMax = Number.isFinite(Number(cat.out_max)) ? Number(cat.out_max) : oldMax;
    if (cat.mode === "explicit_scores" && cat.scores && typeof cat.scores === "object") {
      Object.keys(cat.scores).forEach((key) => {
        cat.scores[key] = rescaleBetweenRanges(cat.scores[key], currentOutMin, currentOutMax, nextMin, nextMax);
      });
      if (cat.default_score !== undefined) {
        cat.default_score = rescaleBetweenRanges(cat.default_score, currentOutMin, currentOutMax, nextMin, nextMax);
      }
    }
    cat.out_min = nextMin;
    cat.out_max = nextMax;
  }
}

function applyGlobalScoreRange(oldMin, oldMax, nextMin, nextMax) {
  if (!state.config) return;
  if (![oldMin, oldMax, nextMin, nextMax].every((value) => Number.isFinite(Number(value)))) return;
  const fromMin = Number(oldMin);
  const fromMax = Number(oldMax);
  const toMin = Number(nextMin);
  const toMax = Number(nextMax);
  if (Math.abs(toMax - toMin) < 1e-9) return;

  state.config.scoring.out_min = toMin;
  state.config.scoring.out_max = toMax;
  if (Array.isArray(state.config.scoring.categories)) {
    state.config.scoring.categories = state.config.scoring.categories.map((category) => ({
      ...category,
      min: rescaleBetweenRanges(category.min, fromMin, fromMax, toMin, toMax),
      max: rescaleBetweenRanges(category.max, fromMin, fromMax, toMin, toMax),
    }));
  }
  if (state.config.hazard_exposure?.normalization) {
    state.config.hazard_exposure.normalization.out_min = toMin;
    state.config.hazard_exposure.normalization.out_max = toMax;
  }
  TREE_KEYS.forEach((treeKey) => applyGlobalRangeToNode(state.config[treeKey], fromMin, fromMax, toMin, toMax));
}

function ensureNodeSchema(node) {
  if (!node._uid) node._uid = nextUid();
  node.id = node.id || node._uid;
  node.name = node.name || node.id;

  if (Array.isArray(node.children)) {
    node.aggregation = node.aggregation || "weighted_sum";
    node.children.forEach(ensureNodeSchema);
    return;
  }

  if (!node.indicator) {
    node.indicator = {
      type: "numeric",
      column: "",
      normalization: {
        method: "linear",
        direction: "high_worse",
        out_min: 1,
        out_max: 5,
      },
    };
  }
  node.indicator.type = node.indicator.type || "numeric";
  node.indicator.column = node.indicator.column || "";
  if (node.indicator.type === "numeric") {
    node.indicator.normalization = node.indicator.normalization || {};
    node.indicator.normalization.method = node.indicator.normalization.method || "linear";
    node.indicator.normalization.direction = node.indicator.normalization.direction || "high_worse";
    if (node.indicator.normalization.out_min === undefined) node.indicator.normalization.out_min = 1;
    if (node.indicator.normalization.out_max === undefined) node.indicator.normalization.out_max = 5;
  } else {
    node.indicator.categorical = node.indicator.categorical || { mode: "explicit_scores", scores: {} };
    node.indicator.categorical.mode = node.indicator.categorical.mode || "explicit_scores";
    if (node.indicator.categorical.out_min === undefined) node.indicator.categorical.out_min = 1;
    if (node.indicator.categorical.out_max === undefined) node.indicator.categorical.out_max = 5;
    if (!node.indicator.categorical.scores) node.indicator.categorical.scores = {};
    if (!node.indicator.categorical.categories) node.indicator.categorical.categories = [];
    if (!node.indicator.categorical.comparisons) node.indicator.categorical.comparisons = [];
  }
}

function ensureConfigSchema(cfg) {
  cfg.meta = cfg.meta || {};
  cfg.meta.ui = cfg.meta.ui || {};
  cfg.meta.ui.risk_root_name = cfg.meta.ui.risk_root_name || "INFORM Risk";
  cfg.meta.ui.hazard_exposure_name = cfg.meta.ui.hazard_exposure_name || "Hazard + Exposure";

  cfg.hazard_exposure = cfg.hazard_exposure || {};
  cfg.hazard_exposure.column = cfg.hazard_exposure.column || "hazard_exposure_index";
  cfg.hazard_exposure.normalization = cfg.hazard_exposure.normalization || {};
  cfg.hazard_exposure.normalization.method = cfg.hazard_exposure.normalization.method || "linear";
  cfg.hazard_exposure.normalization.direction = cfg.hazard_exposure.normalization.direction || "high_worse";
  if (cfg.hazard_exposure.normalization.out_min === undefined) cfg.hazard_exposure.normalization.out_min = 1;
  if (cfg.hazard_exposure.normalization.out_max === undefined) cfg.hazard_exposure.normalization.out_max = 5;

  cfg.risk_aggregation = cfg.risk_aggregation || { method: "weighted_geometric_mean", inputs: [] };
  cfg.risk_aggregation.method = cfg.risk_aggregation.method || "weighted_geometric_mean";
  cfg.risk_aggregation.inputs = Array.isArray(cfg.risk_aggregation.inputs) ? cfg.risk_aggregation.inputs : [];

  ensureScoringSchema(cfg);
  cfg.hazard_exposure.normalization.out_min = cfg.scoring.out_min;
  cfg.hazard_exposure.normalization.out_max = cfg.scoring.out_max;

  TREE_KEYS.forEach((k) => {
    if (!cfg[k]) {
      cfg[k] = {
        id: k,
        name: k,
        aggregation: "weighted_sum",
        children: [],
      };
    }
    ensureNodeSchema(cfg[k]);
    applyGlobalRangeToNode(cfg[k], cfg.scoring.out_min, cfg.scoring.out_max, cfg.scoring.out_min, cfg.scoring.out_max);
  });
}

function parsePath(path) {
  return path.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

function setByPath(root, path, value) {
  const parts = parsePath(path);
  let cur = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    const nxt = parts[i + 1];
    if (cur[key] === undefined) cur[key] = typeof nxt === "number" ? [] : {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

function parseInputValue(el) {
  const raw = el.value;
  const type = el.dataset.valueType || "string";
  if (type === "number") {
    if (raw === "" && el.dataset.nullable === "1") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return raw;
}

function findNodeInTree(root, uid, parent = null, index = -1) {
  if (!root) return null;
  if (root._uid === uid) return { node: root, parent, index };
  if (!Array.isArray(root.children)) return null;
  for (let i = 0; i < root.children.length; i += 1) {
    const found = findNodeInTree(root.children[i], uid, root, i);
    if (found) return found;
  }
  return null;
}

function findNodeGlobal(uid) {
  for (const treeKey of TREE_KEYS) {
    const found = findNodeInTree(state.config[treeKey], uid);
    if (found) return { ...found, treeKey };
  }
  return null;
}

function isDescendant(candidateRoot, searchUid) {
  if (!candidateRoot) return false;
  if (candidateRoot._uid === searchUid) return true;
  if (!Array.isArray(candidateRoot.children)) return false;
  return candidateRoot.children.some((child) => isDescendant(child, searchUid));
}

function makeGroupNode() {
  const uid = nextUid();
  return {
    _uid: uid,
    id: `group_${uid}`,
    name: "New Group",
    weight: 50,
    aggregation: "weighted_sum",
    children: [],
  };
}

function makeLeafNode() {
  const uid = nextUid();
  const { outMin, outMax } = getGlobalScoreRange();
  return {
    _uid: uid,
    id: `indicator_${uid}`,
    name: "New Indicator",
    weight: 50,
    indicator: {
      type: "numeric",
      column: "",
      normalization: {
        method: "linear",
        direction: "high_worse",
        out_min: outMin,
        out_max: outMax,
      },
    },
  };
}

function getTreeUi(treeKey) {
  if (!state.treeUi[treeKey]) {
    state.treeUi[treeKey] = {
      expanded: new Set(),
    };
  }
  return state.treeUi[treeKey];
}

function getAvailableColumns() {
  if (!geojsonCache?.features?.length) return [];
  const cols = new Set();
  geojsonCache.features.forEach((feature) => {
    const props = feature?.properties;
    if (props && typeof props === "object") {
      Object.keys(props).forEach((key) => cols.add(key));
    }
  });
  return Array.from(cols).sort();
}

function parseGeojsonFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "");
        const data = JSON.parse(text);
        if (!data || data.type !== "FeatureCollection" || !Array.isArray(data.features)) {
          reject(new Error("Selected JSON is not a valid GeoJSON FeatureCollection."));
          return;
        }
        resolve(data);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error("Failed to read the selected file."));
    reader.readAsText(file);
  });
}

function loadSelectedGeojsonColumns() {
  const file = shapeFileEl.files?.[0];
  if (!file) {
    geojsonCache = null;
    return Promise.resolve();
  }
  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith(".geojson") && !lowerName.endsWith(".json")) {
    geojsonCache = null;
    return Promise.resolve();
  }

  return parseGeojsonFile(file)
    .then((data) => {
      geojsonCache = data;
      setMessage("GeoJSON loaded for column dropdowns.");
      if (state.config) {
        syncCategoricalCategoriesInTree(state.config.vulnerability_tree);
        syncCategoricalCategoriesInTree(state.config.lack_of_coping_capacity_tree);
      }
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) updateModalPlots();
    })
    .catch((error) => {
      geojsonCache = null;
      setMessage(`Could not parse selected GeoJSON: ${error.message}`);
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) updateModalPlots();
    });
}

function renderColumnSelector({ value = "", globalPath = "", nodeUid = "", nodePath = "", placeholder = "Select column" }) {
  const columns = getAvailableColumns();
  const attrs = [];
  if (globalPath) attrs.push(`data-global-path="${globalPath}"`);
  if (nodeUid && nodePath) attrs.push(`data-node-uid="${nodeUid}"`, `data-node-path="${nodePath}"`);
  const attributeString = attrs.join(" ");

  if (columns.length === 0) {
    return `<input ${attributeString} placeholder="${esc(placeholder)}" value="${esc(value)}" />`;
  }

  const selectedValue = String(value ?? "");
  let options = `<option value="" ${selectedValue === "" ? "selected" : ""}>-- choose column --</option>`;
  columns.forEach((col) => {
    options += `<option value="${esc(col)}" ${col === selectedValue ? "selected" : ""}>${esc(col)}</option>`;
  });
  if (selectedValue && !columns.includes(selectedValue)) {
    options += `<option value="${esc(selectedValue)}" selected>${esc(selectedValue)} (current)</option>`;
  }

  return `<select ${attributeString}>${options}</select>`;
}

function renderGlobalControls() {
  if (!globalControlsEl || !state.config) return;
  ensureScoringSchema(state.config);
  const scoring = state.config.scoring;
  const categories = Array.isArray(scoring.categories) ? scoring.categories : [];
  globalControlsEl.innerHTML = `
    <div class="global-toolbar">
      <div class="global-toolbar-meta">
        <div class="global-toolbar-title">Global Scoring</div>
        <p class="global-controls-note">Range ${esc(formatAxisValue(Number(scoring.out_min)))} to ${esc(
          formatAxisValue(Number(scoring.out_max))
        )} • ${categories.length} risk categories</p>
      </div>
      <div class="global-toolbar-actions">
        <button type="button" class="tiny-btn" data-action="open-scoring-modal" data-scoring-view="range">Normalization Range</button>
        <button type="button" class="tiny-btn" data-action="open-scoring-modal" data-scoring-view="categories">Risk Categories</button>
      </div>
    </div>
  `;
}

function renderScoringModal(view = "range") {
  if (!scoringModalEl || !scoringModalBodyEl || !scoringModalTitleEl || !state.config) return;
  ensureScoringSchema(state.config);
  const scoring = state.config.scoring;
  const categories = Array.isArray(scoring.categories) ? scoring.categories : [];
  state.scoringModalView = view;

  if (view === "categories") {
    const categoryRows = categories
      .map(
        (category, idx) => `
          <div class="global-category-row">
            <input data-global-path="scoring.categories.${idx}.label" value="${esc(category.label)}" placeholder="label" />
            <input data-global-path="scoring.categories.${idx}.min" data-value-type="number" value="${esc(category.min)}" placeholder="min" />
            <input data-global-path="scoring.categories.${idx}.max" data-value-type="number" value="${esc(category.max)}" placeholder="max" />
            <button type="button" class="tiny-btn danger-btn" data-action="remove-risk-category" data-category-idx="${idx}">remove</button>
          </div>
        `
      )
      .join("");
    scoringModalTitleEl.textContent = "Risk Categories";
    scoringModalBodyEl.innerHTML = `
      <div class="global-categories-head">
        <div class="global-categories-headline">Final risk classes</div>
        <div class="modal-sub-actions">
          <button type="button" class="tiny-btn" data-action="reset-risk-categories">Reset categories</button>
          <button type="button" class="tiny-btn" data-action="add-risk-category">Add Category</button>
        </div>
      </div>
      <p class="global-controls-note">These bands assign the final class for the INFORM risk score.</p>
      <div class="global-category-row head">
        <span>Label</span>
        <span>Min</span>
        <span>Max</span>
        <span>Action</span>
      </div>
      ${categoryRows}
    `;
  } else {
    scoringModalTitleEl.textContent = "Normalization Range";
    scoringModalBodyEl.innerHTML = `
      <p class="global-controls-note">This shared range is applied to Hazard + Exposure and all tree-based scores.</p>
      <div class="field-grid">
        <label class="field">Global Min
          <input data-global-path="scoring.out_min" data-value-type="number" value="${esc(scoring.out_min)}" />
        </label>
        <label class="field">Global Max
          <input data-global-path="scoring.out_max" data-value-type="number" value="${esc(scoring.out_max)}" />
        </label>
      </div>
    `;
  }

  scoringModalEl.classList.add("open");
  scoringModalEl.setAttribute("aria-hidden", "false");
}

function closeScoringModal() {
  if (!scoringModalEl) return;
  scoringModalEl.classList.remove("open");
  scoringModalEl.setAttribute("aria-hidden", "true");
  state.scoringModalView = null;
  if (scoringModalBodyEl) scoringModalBodyEl.innerHTML = "";
}

function renderTable(rows) {
  if (!rows || rows.length === 0) {
    previewEl.innerHTML = "<p>No preview rows returned.</p>";
    return;
  }
  const cols = Object.keys(rows[0]);
  const head = `<tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr>`;
  const body = rows
    .map((row) => `<tr>${cols.map((c) => `<td>${row[c] ?? ""}</td>`).join("")}</tr>`)
    .join("");
  previewEl.innerHTML = `<h3>Preview (max 200)</h3><table><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function renderSummary(summary) {
  const riskCol = summary?.outputs?.risk_index || "inform_risk_index";
  const riskCategoryCol = summary?.risk_categories?.column || summary?.outputs?.risk_category || "";
  if (!geojsonCache || !geojsonCache.features || geojsonCache.features.length === 0) {
    summaryEl.innerHTML = "<p>No GeoJSON returned. Enable “include GeoJSON in response” to render the map.</p>";
    return;
  }

  const rows = geojsonCache.features
    .map((feature) => {
      const props = feature.properties || {};
      const value = Number(props[riskCol]);
      return {
        name: props.name || props.admin_name || props.id || "unknown",
        value: Number.isFinite(value) ? value : null,
        category: riskCategoryCol ? String(props[riskCategoryCol] || "") : "",
      };
    })
    .filter((row) => row.value !== null);

  const values = rows.map((row) => row.value);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  rows.sort((a, b) => b.value - a.value);

  const listHtml = rows
    .map(
      (row) => `
        <div class="risk-item">
          <span class="risk-name">${esc(row.name)}</span>
          <span class="risk-item-meta">
            <span class="risk-value">${row.value.toFixed(2)}</span>
            ${row.category ? `<span class="risk-chip">${esc(row.category)}</span>` : ""}
          </span>
        </div>
      `
    )
    .join("");
  const categorySummary = summary?.risk_categories?.bands?.length
    ? `
        <div class="risk-category-summary">
          ${summary.risk_categories.bands
            .map((band) => {
              const label = String(band?.label || "");
              const count = Number(summary?.risk_categories?.counts?.[label] ?? 0);
              return `
                <div class="risk-category-card">
                  <strong>${esc(label)}</strong>
                  <div>${count} areas</div>
                  <div class="risk-category-range">${esc(formatAxisValue(Number(band.min)))} to ${esc(
                    formatAxisValue(Number(band.max))
                  )}</div>
                </div>
              `;
            })
            .join("")}
        </div>
      `
    : "";

  summaryEl.innerHTML = `
    <h3>Risk Map</h3>
    <div class="map-wrap">
      <div id="map"></div>
      <div class="risk-side">
        <div class="legend">
          <div><strong>${esc(riskCol)}</strong></div>
          <div class="legend-bar"></div>
          <div class="legend-labels"><span>${min.toFixed(2)}</span><span>${max.toFixed(2)}</span></div>
        </div>
        ${categorySummary}
        <div class="risk-list">
          <div class="risk-item"><span class="risk-name">Area</span><span class="risk-item-meta"><span class="risk-value">Value</span><span class="risk-chip">Category</span></span></div>
          ${listHtml}
        </div>
      </div>
    </div>
  `;

  renderMapLayer(riskCol, min, max, riskCategoryCol);
}

function ensureMap() {
  const container = document.getElementById("map");
  if (mapInstance && container && mapInstance._container === container) {
    return mapInstance;
  }
  if (mapInstance) {
    mapInstance.remove();
    mapInstance = null;
    mapLayer = null;
  }
  if (!container) return null;
  mapInstance = L.map("map", { zoomControl: true, attributionControl: true });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(mapInstance);
  return mapInstance;
}

function colorForValue(value, min, max) {
  if (!Number.isFinite(value)) return "#cccccc";
  if (min === max) return "#f1c40f";
  const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const hue = (1 - t) * 120;
  return `hsl(${hue}, 70%, 45%)`;
}

function renderMapLayer(riskCol, min, max, riskCategoryCol = "") {
  const map = ensureMap();
  if (!map) return;
  if (mapLayer) {
    map.removeLayer(mapLayer);
  }
  mapLayer = L.geoJSON(geojsonCache, {
    style: (feature) => {
      const value = Number(feature?.properties?.[riskCol]);
      return {
        color: "#335c67",
        weight: 1,
        fillColor: colorForValue(value, min, max),
        fillOpacity: 0.75,
      };
    },
    onEachFeature: (feature, layer) => {
      const props = feature.properties || {};
      const value = Number(props[riskCol]);
      const category = riskCategoryCol ? props[riskCategoryCol] : "";
      const label = props.name || props.admin_name || props.id || "area";
      const display = Number.isFinite(value) ? value.toFixed(2) : "n/a";
      layer.bindPopup(
        `<strong>${esc(label)}</strong><br/>${esc(riskCol)}: ${display}${category ? `<br/>Category: ${esc(category)}` : ""}`
      );
    },
  }).addTo(map);
  try {
    map.fitBounds(mapLayer.getBounds(), { padding: [40, 40], maxZoom: 8 });
  } catch (e) {
    // ignore bounds errors for invalid geometries
  }
  setTimeout(() => {
    map.invalidateSize();
  }, 50);
}

function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
  }, 2200);
}

function setMode(mode) {
  if (!splitLayoutEl) return;
  splitLayoutEl.classList.remove("mode-inputs", "mode-results");
  splitLayoutEl.classList.add(mode === "results" ? "mode-results" : "mode-inputs");
}

function renderNormPlotBlock(kind, nodeUid = null) {
  return `
    <div class="norm-plot" data-kind="${kind}" ${nodeUid ? `data-node-uid="${nodeUid}"` : ""}>
      <div class="norm-plot-title">Normalization preview</div>
      <div class="norm-plot-canvas"></div>
      <div class="norm-plot-note">Bottom axis: raw data values. Top axis: normalized input. Left axis: output score.</div>
    </div>
  `;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function toFiniteNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatAxisValue(value) {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs >= 10000 || (abs > 0 && abs < 0.01)) return value.toExponential(2);
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1).replace(/\.0$/, "");
  return value.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

function extractNumericValues(values) {
  if (!Array.isArray(values)) return [];
  const numeric = [];
  values.forEach((value) => {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) numeric.push(parsed);
  });
  return numeric;
}

function getPlotDomain(norm, values) {
  const numeric = extractNumericValues(values);
  const dataMin = numeric.length ? d3.min(numeric) : null;
  const dataMax = numeric.length ? d3.max(numeric) : null;
  let normMin = toFiniteNumber(norm?.min);
  let normMax = toFiniteNumber(norm?.max);

  if (normMin === null) normMin = dataMin;
  if (normMax === null) normMax = dataMax;

  const rawCandidates = [dataMin, dataMax, normMin, normMax].filter((value) => Number.isFinite(value));
  let rawMin = rawCandidates.length ? d3.min(rawCandidates) : 0;
  let rawMax = rawCandidates.length ? d3.max(rawCandidates) : 1;

  if (!Number.isFinite(normMin)) normMin = rawMin;
  if (!Number.isFinite(normMax)) normMax = rawMax;

  if (Math.abs(normMax - normMin) < 1e-9) {
    normMax = normMin + 1;
    rawMax = Math.max(rawMax, normMax);
  }
  if (Math.abs(rawMax - rawMin) < 1e-9) {
    rawMin -= 0.5;
    rawMax += 0.5;
  }

  return { numeric, normMin, normMax, rawMin, rawMax };
}

function normalizeRawValue(rawValue, domain) {
  const span = domain.normMax - domain.normMin;
  if (!Number.isFinite(rawValue) || !Number.isFinite(span) || Math.abs(span) < 1e-9) return 0;
  return clamp01((rawValue - domain.normMin) / span);
}

function applyNormalizationCurveBase(x, norm) {
  const method = (norm?.method || "linear").toLowerCase();
  const z = norm?.direction === "low_worse" ? 1 - x : x;
  let y = z;
  if (method === "log") {
    const alpha = Number.isFinite(Number(norm?.alpha)) ? Number(norm.alpha) : 9;
    y = Math.log(1 + alpha * z) / Math.log(1 + alpha);
  } else if (method === "exp") {
    const alpha = Number.isFinite(Number(norm?.alpha)) ? Number(norm.alpha) : 3;
    y = (Math.exp(alpha * z) - 1) / (Math.exp(alpha) - 1);
  } else if (method === "gaussian") {
    const mu = Number.isFinite(Number(norm?.mu)) ? Number(norm.mu) : 0.5;
    const sigma = Number.isFinite(Number(norm?.sigma)) ? Number(norm.sigma) : 0.2;
    const dz = (z - mu) / (sigma || 0.2);
    y = Math.exp(-0.5 * dz * dz);
  } else if (method === "sigmoid") {
    const k = Number.isFinite(Number(norm?.k)) ? Number(norm.k) : 10;
    const x0 = Number.isFinite(Number(norm?.x0)) ? Number(norm.x0) : 0.5;
    y = 1 / (1 + Math.exp(-k * (z - x0)));
  }
  return Number.isFinite(y) ? y : 0;
}

function createNormalizationMapper(norm, domain) {
  const method = (norm?.method || "linear").toLowerCase();
  if (method !== "gaussian") {
    return (x) => clamp01(applyNormalizationCurveBase(x, norm));
  }

  const referenceInputs = domain.numeric.length
    ? domain.numeric.map((value) => normalizeRawValue(value, domain))
    : d3.range(0, 1.001, 0.01);
  const referenceValues = referenceInputs.map((value) => applyNormalizationCurveBase(value, norm));
  const refMin = d3.min(referenceValues) ?? 0;
  const refMax = d3.max(referenceValues) ?? 1;

  return (x) => clamp01((applyNormalizationCurveBase(x, norm) - refMin) / (refMax - refMin + 1e-9));
}

function buildHistogramBins(numeric, domain, count) {
  const bins = new Array(count).fill(0);
  if (!numeric.length) return bins;
  const span = domain.rawMax - domain.rawMin;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-9) {
    bins[0] = numeric.length;
    return bins;
  }
  numeric.forEach((value) => {
    const idx = Math.min(count - 1, Math.max(0, Math.floor(((value - domain.rawMin) / span) * count)));
    bins[idx] += 1;
  });
  return bins;
}

function drawXAxisTicks(ticks, toPx, axisY, tickDirection, formatter) {
  return ticks
    .map((tick) => {
      const px = toPx(tick);
      return `
        <line x1="${px.toFixed(2)}" y1="${axisY}" x2="${px.toFixed(2)}" y2="${(axisY + tickDirection * 5).toFixed(
        2
      )}" stroke="#aabcc2" />
        <text x="${px.toFixed(2)}" y="${(axisY + tickDirection * 16).toFixed(
        2
      )}" font-size="10" fill="#55656b" text-anchor="middle">${esc(formatter(tick))}</text>
      `;
    })
    .join("");
}

function drawNormalizationPlot(container, norm, values = null) {
  const width = 360;
  const height = 220;
  const margin = { top: 38, right: 16, bottom: 42, left: 56 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const domain = getPlotDomain(norm, values);
  const mapper = createNormalizationMapper(norm, domain);
  const outMin = toFiniteNumber(norm?.out_min) ?? 1;
  const outMax = toFiniteNumber(norm?.out_max) ?? 5;
  const scoreSpan = Math.abs(outMax - outMin) < 1e-9 ? 1 : outMax - outMin;
  const binCount = 16;
  const bins = buildHistogramBins(domain.numeric, domain, binCount);
  const maxBin = d3.max(bins) ?? 0;

  const rawToPx = (rawValue) => margin.left + ((rawValue - domain.rawMin) / (domain.rawMax - domain.rawMin)) * innerW;
  const scoreToPy = (scoreValue) => height - margin.bottom - ((scoreValue - outMin) / scoreSpan) * innerH;

  const points = [];
  for (let i = 0; i <= 120; i += 1) {
    const rawValue = domain.rawMin + ((domain.rawMax - domain.rawMin) * i) / 120;
    const normalizedValue = normalizeRawValue(rawValue, domain);
    const scoreValue = outMin + (outMax - outMin) * mapper(normalizedValue);
    points.push([rawToPx(rawValue), scoreToPy(scoreValue)]);
  }
  const path = points.map((point, idx) => `${idx === 0 ? "M" : "L"}${point[0].toFixed(2)},${point[1].toFixed(2)}`).join(" ");
  const bars = bins
    .map((count, idx) => {
      const rawStart = domain.rawMin + ((domain.rawMax - domain.rawMin) * idx) / binCount;
      const rawEnd = domain.rawMin + ((domain.rawMax - domain.rawMin) * (idx + 1)) / binCount;
      const x = rawToPx(rawStart);
      const nextX = rawToPx(rawEnd);
      const barHeight = maxBin > 0 ? (count / maxBin) * innerH : 0;
      return `<rect x="${(x + 1).toFixed(2)}" y="${(height - margin.bottom - barHeight).toFixed(2)}" width="${Math.max(
        1,
        nextX - x - 2
      ).toFixed(2)}" height="${barHeight.toFixed(2)}" rx="2" fill="rgba(10, 147, 150, 0.18)" />`;
    })
    .join("");
  const rawTicks = d3.ticks(domain.rawMin, domain.rawMax, 4);
  const normalizedTicks = [0, 0.25, 0.5, 0.75, 1].map((tick) => domain.normMin + tick * (domain.normMax - domain.normMin));
  const scoreTicks = d3.ticks(outMin, outMax, 4);
  const grid = scoreTicks
    .map((tick) => {
      const py = scoreToPy(tick);
      return `<line x1="${margin.left}" y1="${py.toFixed(2)}" x2="${width - margin.right}" y2="${py.toFixed(
        2
      )}" stroke="#edf3f5" />`;
    })
    .join("");
  const yTicks = scoreTicks
    .map((tick) => {
      const py = scoreToPy(tick);
      return `
        <line x1="${margin.left - 5}" y1="${py.toFixed(2)}" x2="${margin.left}" y2="${py.toFixed(2)}" stroke="#aabcc2" />
        <text x="${margin.left - 8}" y="${(py + 3).toFixed(2)}" font-size="10" fill="#55656b" text-anchor="end">${esc(
        formatAxisValue(tick)
      )}</text>
      `;
    })
    .join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Normalization curve">
      <rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="#f7fbfc" />
      ${grid}
      ${bars}
      <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width - margin.right}" y2="${height - margin.bottom}" stroke="#c5d3d7" />
      <line x1="${margin.left}" y1="${margin.top}" x2="${width - margin.right}" y2="${margin.top}" stroke="#dbe6e9" />
      <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height - margin.bottom}" stroke="#c5d3d7" />
      <path d="${path}" fill="none" stroke="#0a6c70" stroke-width="2.2" />
      ${drawXAxisTicks(rawTicks, rawToPx, height - margin.bottom, 1, formatAxisValue)}
      ${drawXAxisTicks(normalizedTicks, rawToPx, margin.top, -1, (tick) =>
        formatAxisValue((tick - domain.normMin) / (domain.normMax - domain.normMin))
      )}
      ${yTicks}
      <text x="${(margin.left + innerW / 2).toFixed(2)}" y="${height - 8}" font-size="10" fill="#55656b" text-anchor="middle">Raw value</text>
      <text x="${(margin.left + innerW / 2).toFixed(
        2
      )}" y="14" font-size="10" fill="#55656b" text-anchor="middle">Normalized input (0-1)</text>
      <text x="14" y="${(margin.top + innerH / 2).toFixed(
        2
      )}" font-size="10" fill="#55656b" text-anchor="middle" transform="rotate(-90 14 ${(margin.top + innerH / 2).toFixed(
        2
      )})">Score</text>
    </svg>
  `;
}

function updateModalPlots() {
  if (!nodeModalBodyEl) return;
  const plots = nodeModalBodyEl.querySelectorAll(".norm-plot");
  plots.forEach((plot) => {
    const kind = plot.dataset.kind;
    let norm = null;
    let values = null;
    if (kind === "hazard") {
      norm = state.config?.hazard_exposure?.normalization || {};
      const col = state.config?.hazard_exposure?.column;
      if (col && geojsonCache?.features) {
        values = geojsonCache.features.map((f) => f?.properties?.[col]);
      }
    }
    if (kind === "node") {
      const uid = plot.dataset.nodeUid;
      const info = uid ? findNodeGlobal(uid) : null;
      if (info && info.node?.indicator?.type === "numeric") {
        norm = info.node.indicator.normalization || {};
        const col = info.node.indicator.column;
        if (col && geojsonCache?.features) {
          values = geojsonCache.features.map((f) => f?.properties?.[col]);
        }
      }
    }
    const canvas = plot.querySelector(".norm-plot-canvas");
    if (canvas && norm) drawNormalizationPlot(canvas, norm, values);
  });
}

function ensureRiskInput(source, name) {
  const risk = state.config.risk_aggregation;
  risk.inputs = Array.isArray(risk.inputs) ? risk.inputs : [];
  let idx = risk.inputs.findIndex((item) => item.source === source);
  if (idx === -1) {
    risk.inputs.push({ name: name || source, source, weight: 1 });
    idx = risk.inputs.length - 1;
  }
  return idx;
}

function getRiskInputs() {
  const risk = state.config?.risk_aggregation;
  const inputs = Array.isArray(risk?.inputs) ? risk.inputs : [];
  return inputs;
}

function findRiskInputIndex(source) {
  const inputs = getRiskInputs();
  return inputs.findIndex((item) => item.source === source);
}

function addRiskInput(source, name) {
  if (!state.config) return false;
  state.config.risk_aggregation = state.config.risk_aggregation || { method: "weighted_geometric_mean", inputs: [] };
  state.config.risk_aggregation.inputs = Array.isArray(state.config.risk_aggregation.inputs)
    ? state.config.risk_aggregation.inputs
    : [];
  if (findRiskInputIndex(source) !== -1) return false;
  state.config.risk_aggregation.inputs.push({ name: name || source, source, weight: 1 });
  return true;
}

function removeRiskInputsBySource(source) {
  if (!state.config?.risk_aggregation) return;
  const inputs = getRiskInputs();
  state.config.risk_aggregation.inputs = inputs.filter((item) => item.source !== source);
}

function createHazardExposureConfig() {
  if (!state.config) return;
  const { outMin, outMax } = getGlobalScoreRange();
  state.config.hazard_exposure = {
    column: "hazard_exposure_index",
    normalization: {
      method: "linear",
      direction: "high_worse",
      min: 0,
      max: 100,
      out_min: outMin,
      out_max: outMax,
    },
  };
}

function createTreeRoot(treeKey) {
  const node = makeGroupNode();
  if (treeKey === "vulnerability_tree") {
    node.id = "vulnerability_index";
    node.name = "Vulnerability";
  } else if (treeKey === "lack_of_coping_capacity_tree") {
    node.id = "lack_of_coping_capacity_index";
    node.name = "Lack of Coping Capacity";
  } else {
    node.id = treeKey;
    node.name = treeKey;
  }
  node.aggregation = "weighted_sum";
  node.children = [];
  return node;
}

function ensureTreeExists(treeKey) {
  if (!state.config) return;
  if (state.config[treeKey]) return;
  state.config[treeKey] = createTreeRoot(treeKey);
}

function deleteNodeByUid(uid) {
  if (!uid || !state.config) return false;

  if (uid === UI_UIDS.riskRoot) {
    if (!state.config.risk_aggregation) state.config.risk_aggregation = { method: "weighted_geometric_mean", inputs: [] };
    state.config.risk_aggregation.inputs = [];
    return true;
  }

  if (uid === UI_UIDS.hazard) {
    removeRiskInputsBySource("hazard_exposure");
    state.config.hazard_exposure = null;
    return true;
  }

  const vulnRootUid = state.config.vulnerability_tree?._uid;
  if (vulnRootUid && uid === vulnRootUid) {
    removeRiskInputsBySource("computed:vulnerability_index");
    state.config.vulnerability_tree = null;
    return true;
  }

  const lccRootUid = state.config.lack_of_coping_capacity_tree?._uid;
  if (lccRootUid && uid === lccRootUid) {
    removeRiskInputsBySource("computed:lack_of_coping_capacity_index");
    state.config.lack_of_coping_capacity_tree = null;
    return true;
  }

  const info = findNodeGlobal(uid);
  if (info?.parent) {
    info.parent.children.splice(info.index, 1);
    return true;
  }
  return false;
}

function buildUnifiedTree() {
  state.uiNodes = {};
  const hazardUid = UI_UIDS.hazard;
  const riskRootUid = UI_UIDS.riskRoot;
  const riskInputs = getRiskInputs();
  const sources = new Set(riskInputs.map((x) => x?.source).filter(Boolean));

  const hazardNode = {
    _uid: hazardUid,
    name: state.config?.meta?.ui?.hazard_exposure_name || "Hazard + Exposure",
  };
  state.uiNodes[hazardUid] = { kind: "hazard_exposure" };

  const vulnRoot = state.config.vulnerability_tree;
  const lccRoot = state.config.lack_of_coping_capacity_tree;

  const missingVuln = {
    _uid: UI_UIDS.missingVulnerability,
    name: "Vulnerability (missing)",
  };
  const missingLcc = {
    _uid: UI_UIDS.missingLcc,
    name: "Lack of Coping Capacity (missing)",
  };

  const children = [];
  const showHazard = Boolean(state.config.hazard_exposure) || sources.has("hazard_exposure");
  const showVuln = Boolean(vulnRoot) || sources.has("computed:vulnerability_index");
  const showLcc = Boolean(lccRoot) || sources.has("computed:lack_of_coping_capacity_index");

  if (showHazard) children.push(hazardNode);
  if (showVuln) children.push(vulnRoot || missingVuln);
  if (showLcc) children.push(lccRoot || missingLcc);

  const root = {
    _uid: riskRootUid,
    name: state.config?.meta?.ui?.risk_root_name || "INFORM Risk",
    children,
  };
  state.uiNodes[riskRootUid] = { kind: "risk_root" };

  const register = (node, treeKey) => {
    state.uiNodes[node._uid] = { kind: "tree_node", treeKey, node };
    if (Array.isArray(node.children)) node.children.forEach((child) => register(child, treeKey));
  };
  if (vulnRoot) register(vulnRoot, "vulnerability_tree");
  if (lccRoot) register(lccRoot, "lack_of_coping_capacity_tree");
  if (!vulnRoot && showVuln) state.uiNodes[missingVuln._uid] = { kind: "missing_tree", treeKey: "vulnerability_tree" };
  if (!lccRoot && showLcc) state.uiNodes[missingLcc._uid] = { kind: "missing_tree", treeKey: "lack_of_coping_capacity_tree" };

  return root;
}

function renderUnifiedTreeViz() {
  const rootNode = buildUnifiedTree();
  renderTreeViz(rootNode, informTreeVizEl);
}

function renderTreeViz(rootNode, containerEl) {
  if (!containerEl || !window.d3 || !rootNode) return;

  const d3 = window.d3;
  const hierarchy = d3.hierarchy(rootNode, (d) => d.children || null);
  const nodeHeight = 60;
  const nodeWidth = 180;
  const layout = d3.tree().nodeSize([nodeHeight, nodeWidth]);
  layout(hierarchy);

  const nodes = hierarchy.descendants();
  const links = hierarchy.links();
  if (nodes.length === 0) return;

  const minX = d3.min(nodes, (d) => d.x) ?? 0;
  const maxX = d3.max(nodes, (d) => d.x) ?? 0;
  const minY = d3.min(nodes, (d) => d.y) ?? 0;
  const maxY = d3.max(nodes, (d) => d.y) ?? 0;
  const margin = { top: 20, right: 20, bottom: 20, left: 20 };
  const shiftX = margin.left - minY;
  const shiftY = margin.top - minX;
  nodes.forEach((node) => {
    node.y += shiftX;
    node.x += shiftY;
  });
  const width = (maxY - minY) + margin.left + margin.right + nodeWidth * 0.6;
  const height = (maxX - minX) + margin.top + margin.bottom;

  containerEl.innerHTML = "";
  const svg = d3
    .select(containerEl)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("preserveAspectRatio", "xMinYMin meet");

  const g = svg.append("g");

  const zoom = d3
    .zoom()
    .scaleExtent([0.2, 2.5])
    .on("zoom", (event) => {
      g.attr("transform", event.transform);
    });

  svg.call(zoom).call(zoom.transform, d3.zoomIdentity);

  const linkPath = d3
    .linkHorizontal()
    .x((d) => d.y)
    .y((d) => d.x);

  g.selectAll(".tree-link")
    .data(links)
    .join("path")
    .attr("class", "tree-link")
    .attr("d", linkPath);

  const nodeGroup = g
    .selectAll(".tree-node-viz")
    .data(nodes)
    .join("g")
    .attr("class", (d) => `tree-node-viz ${d.children ? "group" : "leaf"}`)
    .attr("transform", (d) => `translate(${d.y},${d.x})`)
    .on("click", (event, d) => {
      event.stopPropagation();
      openNodeEditor(d.data);
    });

  nodeGroup.append("circle").attr("r", 8);

  nodeGroup
    .append("text")
    .attr("x", 12)
    .attr("y", 4)
    .text((d) => d.data.name || d.data.id || "node");
}

function openNodeEditor(nodeData) {
  if (!nodeModalEl || !nodeModalBodyEl || !nodeModalTitleEl) return;
  const info = state.uiNodes[nodeData._uid];
  if (!info) return;

  let title = nodeData.name || nodeData.id || "Node";
  let bodyHtml = "";
  let canDelete = false;

  if (info.kind === "risk_root") {
    title = "Risk Aggregation";
    const risk = state.config.risk_aggregation || { method: "weighted_geometric_mean", inputs: [] };
    const inputs = Array.isArray(risk.inputs) ? risk.inputs : [];
    const rows = inputs
      .map((item, i) => {
        const src = String(item?.source || "");
        const label = String(item?.name || src);
        return `
          <div class="inline-row">
            <input data-global-path="risk_aggregation.inputs.${i}.name" value="${esc(label)}" />
            <input value="${esc(src)}" readonly />
            <input data-global-path="risk_aggregation.inputs.${i}.weight" data-value-type="number" value="${esc(
              item?.weight ?? 1
            )}" />
            <button type="button" class="tiny-btn danger-btn" data-action="delete-risk-input" data-risk-idx="${i}">remove</button>
          </div>
        `;
      })
      .join("");
    bodyHtml = `
      <div class="field-grid">
        <label class="field">Name
          <input data-global-path="meta.ui.risk_root_name" value="${esc(state.config?.meta?.ui?.risk_root_name || "INFORM Risk")}" />
        </label>
        <label class="field">Risk Method
          <select data-global-path="risk_aggregation.method">
            <option value="weighted_geometric_mean" ${
              risk.method === "weighted_geometric_mean" ? "selected" : ""
            }>weighted_geometric_mean</option>
            <option value="weighted_sum" ${risk.method === "weighted_sum" ? "selected" : ""}>weighted_sum</option>
          </select>
        </label>
      </div>
      <div class="modal-sub">
        <div class="modal-sub-title">Risk Inputs</div>
        <div class="stack">
          <div class="inline-row">
            <span class="mini-pill">name</span>
            <span class="mini-pill">source</span>
            <span class="mini-pill">weight</span>
            <span class="mini-pill">action</span>
          </div>
          ${rows || `<div class="hint">No risk inputs yet. Add at least one input to compute risk.</div>`}
        </div>
      </div>
      <div class="modal-sub">
        <div class="modal-sub-title">Add Risk Input</div>
        <div class="modal-sub-actions">
          <button type="button" class="tiny-btn" data-action="add-risk-source" data-source="hazard_exposure">Add Hazard + Exposure</button>
          <button type="button" class="tiny-btn" data-action="add-risk-source" data-source="computed:vulnerability_index">Add Vulnerability</button>
          <button type="button" class="tiny-btn" data-action="add-risk-source" data-source="computed:lack_of_coping_capacity_index">Add Coping Capacity</button>
        </div>
        <div class="inline-row">
          <input data-risk-column placeholder="column name (for source: column:...)" />
          <button type="button" class="tiny-btn" data-action="add-risk-column">Add Column Source</button>
        </div>
      </div>
      <div class="modal-sub">
        <div class="modal-sub-title">Restore Deleted Trees</div>
        <div class="modal-sub-actions">
          <button type="button" class="tiny-btn" data-action="create-hazard">Create Hazard + Exposure</button>
          <button type="button" class="tiny-btn" data-action="create-tree" data-tree-key="vulnerability_tree">Create Vulnerability Tree</button>
          <button type="button" class="tiny-btn" data-action="create-tree" data-tree-key="lack_of_coping_capacity_tree">Create Coping Capacity Tree</button>
        </div>
      </div>
    `;
    canDelete = true;
  } else if (info.kind === "hazard_exposure") {
    title = "Hazard + Exposure";
    const hz = state.config.hazard_exposure;
    const n = hz?.normalization || {};
    const hzIdx = findRiskInputIndex("hazard_exposure");
    const riskControl =
      hzIdx >= 0
        ? `<label class="field">Risk Weight
            <input data-global-path="risk_aggregation.inputs.${hzIdx}.weight" data-value-type="number" value="${esc(
              state.config.risk_aggregation.inputs[hzIdx].weight
            )}" />
          </label>`
        : `<div class="hint">
            Hazard + Exposure is not currently part of Risk aggregation.
            <button type="button" class="tiny-btn" data-action="add-risk-source" data-source="hazard_exposure">Add to Risk</button>
          </div>`;
    bodyHtml = `
      <div class="field-grid">
        <label class="field">Name
          <input data-global-path="meta.ui.hazard_exposure_name" value="${esc(
            state.config?.meta?.ui?.hazard_exposure_name || "Hazard + Exposure"
          )}" />
        </label>
        ${riskControl}
        ${
          hz
            ? `
              <label class="field">Column
                ${renderColumnSelector({
                  value: hz.column,
                  globalPath: "hazard_exposure.column",
                  placeholder: "hazard/exposure field",
                })}
              </label>
              <label class="field">Method
                <select data-global-path="hazard_exposure.normalization.method">
                  ${["linear", "log", "exp", "gaussian", "sigmoid"]
                    .map((m) => `<option value="${m}" ${n.method === m ? "selected" : ""}>${m}</option>`)
                    .join("")}
                </select>
              </label>
              <label class="field">Direction
                <select data-global-path="hazard_exposure.normalization.direction">
                  <option value="high_worse" ${n.direction === "high_worse" ? "selected" : ""}>high_worse</option>
                  <option value="low_worse" ${n.direction === "low_worse" ? "selected" : ""}>low_worse</option>
                </select>
              </label>
              <label class="field">Min
                <input data-global-path="hazard_exposure.normalization.min" data-value-type="number" data-nullable="1" value="${esc(
                  n.min
                )}" />
              </label>
              <label class="field">Max
                <input data-global-path="hazard_exposure.normalization.max" data-value-type="number" data-nullable="1" value="${esc(
                  n.max
                )}" />
              </label>
            `
            : `
              <div class="hint">
                Hazard + Exposure settings were deleted.
                <button type="button" class="tiny-btn" data-action="create-hazard">Create Hazard + Exposure</button>
              </div>
            `
        }
      </div>
      ${hz ? renderNormPlotBlock("hazard") : ""}
    `;
    canDelete = true;
  } else if (info.kind === "missing_tree") {
    const treeKey = info.treeKey;
    title = treeKey === "vulnerability_tree" ? "Vulnerability" : "Lack of Coping Capacity";
    bodyHtml = `
      <div class="hint">
        This tree was deleted. Create a new empty tree root to start building again.
      </div>
      <div class="modal-sub-actions">
        <button type="button" class="tiny-btn" data-action="create-tree" data-tree-key="${esc(treeKey)}">Create Tree</button>
        <button type="button" class="tiny-btn" data-action="add-risk-source" data-source="${
          treeKey === "vulnerability_tree" ? "computed:vulnerability_index" : "computed:lack_of_coping_capacity_index"
        }">Add to Risk</button>
      </div>
    `;
    canDelete = false;
  } else if (info.kind === "tree_node") {
    const node = info.node;
    const isGroup = Array.isArray(node.children);
    const isRoot = node === state.config.vulnerability_tree || node === state.config.lack_of_coping_capacity_tree;
    const riskSource =
      node === state.config.vulnerability_tree
        ? "computed:vulnerability_index"
        : node === state.config.lack_of_coping_capacity_tree
        ? "computed:lack_of_coping_capacity_index"
        : null;
    const riskIdx = riskSource ? findRiskInputIndex(riskSource) : -1;
    const addControls = isGroup
      ? `
        <div class="modal-sub">
          <div class="modal-sub-title">Add Child</div>
          <div class="modal-sub-actions">
            <button type="button" class="tiny-btn" data-action="add-group" data-parent-uid="${node._uid}">Add Group</button>
            <button type="button" class="tiny-btn" data-action="add-leaf" data-parent-uid="${node._uid}">Add Indicator</button>
          </div>
        </div>
      `
      : "";

    bodyHtml = `
      <div class="field-grid">
        <label class="field">Name
          <input data-node-uid="${node._uid}" data-node-path="name" value="${esc(node.name)}" />
        </label>
        ${
          riskSource
            ? riskIdx >= 0
              ? `<label class="field">Risk Weight
                  <input data-global-path="risk_aggregation.inputs.${riskIdx}.weight" data-value-type="number" value="${esc(
                    state.config.risk_aggregation.inputs[riskIdx].weight
                  )}" />
                </label>`
              : `<div class="hint">
                  This node is not part of Risk aggregation.
                  <button type="button" class="tiny-btn" data-action="add-risk-source" data-source="${esc(riskSource)}">Add to Risk</button>
                </div>`
            : !isRoot
            ? `<label class="field">Weight
                <input data-node-uid="${node._uid}" data-node-path="weight" data-value-type="number" value="${esc(
                  node.weight
                )}" />
              </label>`
            : ""
        }
        ${
          isGroup
            ? `<label class="field">Aggregation
                <select data-node-uid="${node._uid}" data-node-path="aggregation">
                  <option value="weighted_sum" ${node.aggregation === "weighted_sum" ? "selected" : ""}>weighted_sum</option>
                  <option value="weighted_geometric_mean" ${
                    node.aggregation === "weighted_geometric_mean" ? "selected" : ""
                  }>weighted_geometric_mean</option>
                  <option value="max" ${node.aggregation === "max" ? "selected" : ""}>max</option>
                  <option value="min" ${node.aggregation === "min" ? "selected" : ""}>min</option>
                </select>
              </label>`
            : ""
        }
        ${
          isGroup
            ? ""
            : `<label class="field">Type
                <select data-node-uid="${node._uid}" data-node-path="indicator.type" data-rerender="1">
                  <option value="numeric" ${node.indicator.type === "numeric" ? "selected" : ""}>numeric</option>
                  <option value="categorical" ${node.indicator.type === "categorical" ? "selected" : ""}>categorical</option>
                </select>
              </label>
              <label class="field">Column
                ${renderColumnSelector({
                  value: node.indicator.column,
                  nodeUid: node._uid,
                  nodePath: "indicator.column",
                  placeholder: "indicator field",
                })}
              </label>`
        }
      </div>
      ${
        isGroup
          ? ""
          : node.indicator.type === "numeric"
          ? `${renderNumericEditor(node)}${renderNormPlotBlock("node", node._uid)}`
          : renderCategoricalEditor(node)
      }
      ${addControls}
    `;
    canDelete = true;
  }

  nodeModalTitleEl.textContent = title;
  nodeModalBodyEl.innerHTML = bodyHtml;
  if (nodeModalDeleteEl) {
    nodeModalDeleteEl.style.display = canDelete ? "inline-flex" : "none";
    nodeModalDeleteEl.dataset.deleteUid = canDelete ? nodeData._uid : "";
  }
  nodeModalEl.classList.add("open");
  nodeModalEl.setAttribute("aria-hidden", "false");
  updateModalPlots();
}

function closeNodeEditor() {
  if (!nodeModalEl) return;
  nodeModalEl.classList.remove("open");
  nodeModalEl.setAttribute("aria-hidden", "true");
  if (nodeModalBodyEl) nodeModalBodyEl.innerHTML = "";
}

function attachSplitter() {
  if (!splitLayoutEl || !splitterEl) return;
  let dragging = false;

  const onMove = (e) => {
    if (!dragging) return;
    const rect = splitLayoutEl.getBoundingClientRect();
    const min = rect.width * 0.3;
    const max = rect.width * 0.7;
    const next = Math.min(max, Math.max(min, e.clientX - rect.left));
    splitLayoutEl.style.setProperty("--left-width", `${next}px`);
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.userSelect = "";
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };

  splitterEl.addEventListener("mousedown", (e) => {
    if (window.innerWidth < 1020) return;
    dragging = true;
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    e.preventDefault();
  });
}

function renderExplicitRows(node) {
  const catConfig = node.indicator.categorical || {};
  const scores = catConfig.scores || {};
  const categories = Array.isArray(catConfig.categories) ? [...catConfig.categories] : [];
  const categoryKeys = Object.keys(scores);
  const allCategories = Array.from(new Set([...categories, ...categoryKeys]));
  if (allCategories.length === 0) allCategories.push("");

  const rows = allCategories
    .map((category, i) => {
      const scoreValue = scores[category] !== undefined ? scores[category] : Number.isFinite(Number(catConfig.out_min)) ? Number(catConfig.out_min) : 1;
      return `
        <div class="inline-row">
          <input placeholder="category" data-cat-kind="score-key" data-node-uid="${node._uid}" data-score-idx="${i}" value="${esc(category)}" />
          <input placeholder="score" data-cat-kind="score-value" data-node-uid="${node._uid}" data-score-idx="${i}" data-value-type="number" value="${esc(scoreValue)}" />
          <button type="button" class="tiny-btn danger-btn" data-action="remove-score-row" data-node-uid="${node._uid}" data-score-idx="${i}">remove</button>
        </div>
      `;
    })
    .join("");

  return `
    <div class="stack">
      ${rows}
      <div class="inline-row">
        <button type="button" class="tiny-btn" data-action="refresh-categorical-categories" data-node-uid="${node._uid}">Load categories from data</button>
        <button type="button" class="tiny-btn" data-action="add-score-row" data-node-uid="${node._uid}">Add Category</button>
      </div>
    </div>
  `;
}

function renderPairwiseRows(node) {
  const cat = node.indicator.categorical;
  const comparisons = Array.isArray(cat.comparisons) ? cat.comparisons : [];
  const rows = comparisons
    .map(
      (cmp, i) => `
        <div class="inline-row">
          <input placeholder="cat A" data-cat-kind="pair-a" data-node-uid="${node._uid}" data-pair-idx="${i}" value="${esc(cmp[0] ?? "")}" />
          <input placeholder="cat B" data-cat-kind="pair-b" data-node-uid="${node._uid}" data-pair-idx="${i}" value="${esc(cmp[1] ?? "")}" />
          <input placeholder="pref" data-cat-kind="pair-pref" data-node-uid="${node._uid}" data-pair-idx="${i}" data-value-type="number" value="${esc(cmp[2] ?? 1)}" />
          <button type="button" class="tiny-btn danger-btn" data-action="remove-pair-row" data-node-uid="${node._uid}" data-pair-idx="${i}">remove</button>
        </div>
      `
    )
    .join("");
  return `
    <div class="field-grid">
      <label class="field">Categories (comma separated)
        <input data-cat-kind="categories" data-node-uid="${node._uid}" value="${esc((cat.categories || []).join(","))}" />
      </label>
      <div class="hint">Pairwise scores are rescaled to the global scoring range at the top of the page.</div>
    </div>
    <div class="stack">
      ${rows}
      <button type="button" class="tiny-btn" data-action="add-pair-row" data-node-uid="${node._uid}">Add Pairwise Comparison</button>
    </div>
  `;
}

function renderNumericEditor(node) {
  const n = node.indicator.normalization || {};
  return `
    <details class="details-block" open>
      <summary>Normalization</summary>
      <div class="field-grid">
        <label class="field">Method
          <select data-node-uid="${node._uid}" data-node-path="indicator.normalization.method">
            ${["linear", "log", "exp", "gaussian", "sigmoid"]
              .map((m) => `<option value="${m}" ${n.method === m ? "selected" : ""}>${m}</option>`)
              .join("")}
          </select>
        </label>
        <label class="field">Direction
          <select data-node-uid="${node._uid}" data-node-path="indicator.normalization.direction">
            <option value="high_worse" ${n.direction === "high_worse" ? "selected" : ""}>high_worse</option>
            <option value="low_worse" ${n.direction === "low_worse" ? "selected" : ""}>low_worse</option>
          </select>
        </label>
        <label class="field">Min
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.min" data-value-type="number" data-nullable="1" value="${esc(
            n.min
          )}" />
        </label>
        <label class="field">Max
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.max" data-value-type="number" data-nullable="1" value="${esc(
            n.max
          )}" />
        </label>
        <label class="field">alpha (log/exp)
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.alpha" data-value-type="number" data-nullable="1" value="${esc(
            n.alpha
          )}" />
        </label>
        <label class="field">mu (gaussian)
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.mu" data-value-type="number" data-nullable="1" value="${esc(
            n.mu
          )}" />
        </label>
        <label class="field">sigma (gaussian)
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.sigma" data-value-type="number" data-nullable="1" value="${esc(
            n.sigma
          )}" />
        </label>
        <label class="field">k (sigmoid)
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.k" data-value-type="number" data-nullable="1" value="${esc(
            n.k
          )}" />
        </label>
        <label class="field">x0 (sigmoid)
          <input data-node-uid="${node._uid}" data-node-path="indicator.normalization.x0" data-value-type="number" data-nullable="1" value="${esc(
            n.x0
          )}" />
        </label>
      </div>
    </details>
  `;
}

function renderCategoricalEditor(node) {
  return `
    <details class="details-block" open>
      <summary>Categorical Settings</summary>
      <div class="field-grid">
        <label class="field">Categorical Mode
          <select data-node-uid="${node._uid}" data-node-path="indicator.categorical.mode" data-rerender="1">
            <option value="explicit_scores" ${
              node.indicator.categorical.mode === "explicit_scores" ? "selected" : ""
            }>explicit_scores</option>
            <option value="pairwise" ${node.indicator.categorical.mode === "pairwise" ? "selected" : ""}>pairwise</option>
          </select>
        </label>
      </div>
      ${
        node.indicator.categorical.mode === "pairwise"
          ? renderPairwiseRows(node)
          : `
            <div class="hint">Explicit categorical scores follow the global scoring range at the top of the page.</div>
            ${renderExplicitRows(node)}
          `
      }
    </details>
  `;
}

function renderLeafEditor(node) {
  const type = node.indicator.type || "numeric";
  return `
    <div class="field-grid">
      <label class="field">Indicator Type
        <select data-node-uid="${node._uid}" data-node-path="indicator.type" data-rerender="1">
          <option value="numeric" ${type === "numeric" ? "selected" : ""}>numeric</option>
          <option value="categorical" ${type === "categorical" ? "selected" : ""}>categorical</option>
        </select>
      </label>
      <label class="field">Column
        <input data-node-uid="${node._uid}" data-node-path="indicator.column" value="${esc(node.indicator.column)}" />
      </label>
    </div>
    ${
      type === "numeric"
        ? renderNumericEditor(node)
        : renderCategoricalEditor(node)
    }
  `;
}

function renderTreeChildren(parentNode, treeKey, expanded) {
  const kids = parentNode.children || [];
  let html = `<div class="tree-children ${expanded ? "" : "collapsed"}">`;
  html += `<div class="drop-zone compact" data-drop-parent="${parentNode._uid}" data-drop-index="0"></div>`;
  kids.forEach((child, idx) => {
    html += renderTreeRow(child, treeKey, false);
    html += `<div class="drop-zone compact" data-drop-parent="${parentNode._uid}" data-drop-index="${idx + 1}"></div>`;
  });
  html += "</div>";
  return html;
}

function renderInlineEditor(node, isRoot) {
  const isGroup = Array.isArray(node.children);
  const weightField = isRoot
    ? ""
    : `<label class="mini-field">Weight
        <input data-node-uid="${node._uid}" data-node-path="weight" data-value-type="number" value="${esc(
          node.weight
        )}" />
      </label>`;

  if (isGroup) {
    return `
      <div class="tree-row-editor">
        <label class="mini-field">Name
          <input data-node-uid="${node._uid}" data-node-path="name" value="${esc(node.name)}" />
        </label>
        ${weightField}
        <label class="mini-field">Aggregation
          <select data-node-uid="${node._uid}" data-node-path="aggregation">
            <option value="weighted_sum" ${node.aggregation === "weighted_sum" ? "selected" : ""}>weighted_sum</option>
            <option value="weighted_geometric_mean" ${
              node.aggregation === "weighted_geometric_mean" ? "selected" : ""
            }>weighted_geometric_mean</option>
            <option value="max" ${node.aggregation === "max" ? "selected" : ""}>max</option>
            <option value="min" ${node.aggregation === "min" ? "selected" : ""}>min</option>
          </select>
        </label>
      </div>
    `;
  }

  const type = node.indicator?.type || "numeric";
  const method = node.indicator?.normalization?.method || "linear";
  return `
    <div class="tree-row-editor">
      <label class="mini-field">Name
        <input data-node-uid="${node._uid}" data-node-path="name" value="${esc(node.name)}" />
      </label>
      ${weightField}
      <label class="mini-field">Type
        <select data-node-uid="${node._uid}" data-node-path="indicator.type" data-rerender="1">
          <option value="numeric" ${type === "numeric" ? "selected" : ""}>numeric</option>
          <option value="categorical" ${type === "categorical" ? "selected" : ""}>categorical</option>
        </select>
      </label>
      <label class="mini-field">Column
        <input data-node-uid="${node._uid}" data-node-path="indicator.column" value="${esc(node.indicator.column)}" />
      </label>
      ${
        type === "numeric"
          ? `<label class="mini-field">Norm
              <select data-node-uid="${node._uid}" data-node-path="indicator.normalization.method">
                ${["linear", "log", "exp", "gaussian", "sigmoid"]
                  .map((m) => `<option value="${m}" ${method === m ? "selected" : ""}>${m}</option>`)
                  .join("")}
              </select>
            </label>`
          : `<span class="mini-pill">categorical</span>`
      }
    </div>
  `;
}

function renderTreeRow(node, treeKey, isRoot) {
  const isGroup = Array.isArray(node.children);
  const ui = getTreeUi(treeKey);
  const expanded = isRoot || ui.expanded.has(node._uid);
  const weightLabel = !isRoot && node.weight !== undefined ? ` • weight ${esc(node.weight)}` : "";
  const summary = isGroup
    ? `${(node.children || []).length} children`
    : node.indicator?.column
    ? `col: ${esc(node.indicator.column)}`
    : "no column";

  return `
    <div class="tree-row" data-node-uid="${node._uid}" data-draggable="${
      isRoot ? "0" : "1"
    }" draggable="${isRoot ? "false" : "true"}">
      <div class="tree-row-main" data-node-uid="${node._uid}" data-tree-key="${treeKey}">
        ${
          isGroup
            ? `<button type="button" class="toggle-btn" data-action="toggle-node" data-node-uid="${node._uid}" data-tree-key="${treeKey}">
                ${expanded ? "▾" : "▸"}
              </button>`
            : `<span class="toggle-spacer"></span>`
        }
        <div class="tree-row-text">
          <div class="tree-row-title">${esc(node.name || node.id || "node")}</div>
          <div class="tree-row-meta">${isGroup ? "group" : "indicator"} • ${summary}${weightLabel}</div>
        </div>
      </div>
      <div class="tree-row-actions">
        ${
          isGroup
            ? `
              <button type="button" class="tiny-btn" data-action="add-group" data-parent-uid="${node._uid}">Add Group</button>
              <button type="button" class="tiny-btn" data-action="add-leaf" data-parent-uid="${node._uid}">Add Indicator</button>
            `
            : ""
        }
        <button type="button" class="tiny-btn danger-btn" data-action="delete-node" data-node-uid="${node._uid}">Delete</button>
      </div>
    </div>
    ${renderInlineEditor(node, isRoot)}
    ${
      !isGroup
        ? node.indicator.type === "numeric"
          ? renderNumericEditor(node)
          : renderCategoricalEditor(node)
        : ""
    }
    ${isGroup ? renderTreeChildren(node, treeKey, expanded) : ""}
  `;
}

function renderEditors() {
  if (!state.config) return;
  renderGlobalControls();
  renderUnifiedTreeViz();
  if (scoringModalEl?.classList.contains("open") && state.scoringModalView) {
    renderScoringModal(state.scoringModalView);
  }
}

async function loadDefaultConfig() {
  setMessage("Loading default INFORM-style config...");
  const res = await fetch("/api/default-config");
  if (!res.ok) {
    setMessage("Failed to fetch default config.");
    return;
  }
  state.config = await res.json();
  ensureConfigSchema(state.config);
  renderEditors();
  setMessage("Default config loaded. Build the tree visually and run.");
}

function cleanNodeForApi(node) {
  const out = {};
  Object.keys(node).forEach((k) => {
    if (k === "_uid") return;
    if (k === "children" && Array.isArray(node.children)) {
      out.children = node.children.map(cleanNodeForApi);
      return;
    }
    out[k] = node[k];
  });
  return out;
}

function buildApiConfig() {
  const cfg = deepClone(state.config);
  ensureScoringSchema(cfg);
  TREE_KEYS.forEach((key) => {
    if (cfg[key]) cfg[key] = cleanNodeForApi(cfg[key]);
    else delete cfg[key];
  });
  return cfg;
}

function validateTree(node, pathLabel) {
  if (Array.isArray(node.children)) {
    if (node.children.length === 0) return `${pathLabel} has no children.`;
    for (let i = 0; i < node.children.length; i += 1) {
      const label = node.children[i].name || node.children[i].id || `node_${i}`;
      const err = validateTree(node.children[i], `${pathLabel} > ${label}`);
      if (err) return err;
    }
    return null;
  }
  if (!node.indicator || !node.indicator.column) return `${pathLabel} is missing indicator column.`;
  return null;
}

function validateScoringConfig(cfg) {
  const scoring = cfg?.scoring || {};
  const outMin = Number(scoring.out_min);
  const outMax = Number(scoring.out_max);
  if (!Number.isFinite(outMin) || !Number.isFinite(outMax)) return "Global scoring range must be numeric.";
  if (outMax <= outMin) return "Global scoring max must be greater than min.";
  if (String(cfg?.risk_aggregation?.method || "").toLowerCase() === "weighted_geometric_mean" && outMin < 0) {
    return "Global scoring min must be 0 or higher for weighted_geometric_mean risk aggregation.";
  }
  const categories = Array.isArray(scoring.categories) ? scoring.categories : [];
  if (!categories.length) return "Define at least one risk category band.";
  for (let i = 0; i < categories.length; i += 1) {
    const category = categories[i] || {};
    if (!String(category.label || "").trim()) return `Risk category ${i + 1} is missing a label.`;
    if (!Number.isFinite(Number(category.min)) || !Number.isFinite(Number(category.max))) {
      return `Risk category ${i + 1} needs numeric min and max values.`;
    }
    if (Number(category.max) < Number(category.min)) return `Risk category ${i + 1} has max smaller than min.`;
  }
  return null;
}

function validateBeforeRun(cfg) {
  const scoringError = validateScoringConfig(cfg);
  if (scoringError) return scoringError;
  const riskInputs = Array.isArray(cfg?.risk_aggregation?.inputs) ? cfg.risk_aggregation.inputs : [];
  if (!riskInputs.length) return "Risk aggregation needs at least one input.";
  const sources = new Set(riskInputs.map((x) => String(x?.source || "")).filter(Boolean));

  if (sources.has("hazard_exposure")) {
    if (!cfg.hazard_exposure?.column) return "Hazard/Exposure column is required (risk input includes hazard_exposure).";
  }

  if (sources.has("computed:vulnerability_index")) {
    if (!cfg.vulnerability_tree) return "Vulnerability tree is missing (risk input uses computed:vulnerability_index).";
    const err = validateTree(cfg.vulnerability_tree, cfg.vulnerability_tree.name || "vulnerability_tree");
    if (err) return err;
  }

  if (sources.has("computed:lack_of_coping_capacity_index")) {
    if (!cfg.lack_of_coping_capacity_tree)
      return "Lack of Coping Capacity tree is missing (risk input uses computed:lack_of_coping_capacity_index).";
    const err = validateTree(
      cfg.lack_of_coping_capacity_tree,
      cfg.lack_of_coping_capacity_tree.name || "lack_of_coping_capacity_tree"
    );
    if (err) return err;
  }
  return null;
}

async function runCalculation() {
  geojsonCache = null;
  setDownloadButtonsEnabled(false);

  const file = shapeFileEl.files[0];
  if (!file && !useDemoEl?.checked) {
    setMessage("Choose a vector file or enable demo data.");
    return;
  }

  const parsed = buildApiConfig();
  const validationError = validateBeforeRun(parsed);
  if (validationError) {
    setMessage(validationError);
    return;
  }

  const form = new FormData();
  if (file) {
    form.append("file", file);
    form.append("use_demo", "false");
  } else {
    form.append("use_demo", useDemoEl?.checked ? "true" : "false");
  }
  form.append("config_json", JSON.stringify(parsed));
  form.append("include_geojson", String(includeGeojsonEl.checked));

  setMessage("Running Python SMCE calculation...");
  runBtn.disabled = true;

  try {
    const res = await fetch("/api/compute", { method: "POST", body: form });
    const payload = await res.json();
    if (!res.ok) {
      setMessage(payload.error || "Server error.");
      return;
    }

    if (payload.geojson) {
      geojsonCache = payload.geojson;
      setDownloadButtonsEnabled(true);
    }
    renderSummary(payload.summary);
    renderTable(payload.preview);
    setMessage("Calculation finished.");
    if (treePanelEl) treePanelEl.open = false;
    setMode("results");
    showToast("Results ready.");
  } catch (e) {
    setMessage(`Request failed: ${e.message}`);
  } finally {
    runBtn.disabled = false;
  }
}

function setDownloadButtonsEnabled(enabled) {
  if (downloadBtn) downloadBtn.disabled = !enabled;
  if (downloadResultsBtn) downloadResultsBtn.disabled = !enabled;
}

function downloadGeojson() {
  if (!geojsonCache) return;
  const blob = new Blob([JSON.stringify(geojsonCache)], { type: "application/geo+json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "inform_smce_output.geojson";
  a.click();
  URL.revokeObjectURL(url);
}

function moveNode(dragUid, targetParentUid, targetIndex) {
  const moving = findNodeGlobal(dragUid);
  const target = findNodeGlobal(targetParentUid);
  if (!moving || !target || !Array.isArray(target.node.children)) return false;
  if (!moving.parent) return false;
  if (dragUid === targetParentUid) return false;
  if (isDescendant(moving.node, targetParentUid)) return false;

  const sameParent = moving.parent._uid === targetParentUid;
  const node = moving.parent.children.splice(moving.index, 1)[0];
  let insertIndex = targetIndex;
  if (sameParent && moving.index < targetIndex) {
    insertIndex -= 1;
  }
  if (insertIndex < 0) insertIndex = 0;
  if (insertIndex > target.node.children.length) insertIndex = target.node.children.length;
  target.node.children.splice(insertIndex, 0, node);
  return true;
}

function updateExplicitScore(node, idx, kind, value) {
  const cat = node.indicator.categorical;
  const scoresObj = cat.scores || {};
  const categories = Array.isArray(cat.categories) ? [...cat.categories] : [];
  const rowKeys = Array.from(new Set([...categories, ...Object.keys(scoresObj)]));
  while (rowKeys.length <= idx) rowKeys.push("");

  const rowValues = rowKeys.map((k) => {
    if (scoresObj[k] !== undefined) return Number(scoresObj[k]);
    return Number.isFinite(Number(cat.out_min)) ? Number(cat.out_min) : 1;
  });

  if (kind === "key") {
    rowKeys[idx] = String(value).trim();
  }
  if (kind === "value") {
    rowValues[idx] = Number.isFinite(Number(value)) ? Number(value) : 1;
  }

  const nextScores = {};
  const nextCategories = [];
  rowKeys.forEach((key, i) => {
    const cleanKey = String(key).trim();
    if (cleanKey === "") return;
    nextScores[cleanKey] = rowValues[i];
    nextCategories.push(cleanKey);
  });

  cat.scores = nextScores;
  cat.categories = nextCategories;
}

function deriveCategoricalCategoriesFromData(node) {
  if (!node?.indicator || node.indicator.type !== "categorical") return [];
  const column = node.indicator.column;
  if (!column || !geojsonCache?.features?.length) return [];
  const categories = new Set();
  geojsonCache.features.forEach((feature) => {
    const value = feature?.properties?.[column];
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      categories.add(String(value));
    }
  });
  return Array.from(categories).sort();
}

function ensureCategoricalCategories(node) {
  if (!node?.indicator || node.indicator.type !== "categorical") return;
  node.indicator.categorical = node.indicator.categorical || {};
  const cat = node.indicator.categorical;
  cat.mode = cat.mode || "explicit_scores";
  cat.out_min = cat.out_min === undefined ? 1 : cat.out_min;
  cat.out_max = cat.out_max === undefined ? 5 : cat.out_max;
  cat.scores = cat.scores || {};
  cat.categories = Array.isArray(cat.categories) ? cat.categories : [];
  cat.comparisons = Array.isArray(cat.comparisons) ? cat.comparisons : [];

  const derived = deriveCategoricalCategoriesFromData(node);
  if (derived.length && cat.categories.length === 0) {
    cat.categories = derived;
    derived.forEach((category) => {
      if (cat.scores[category] === undefined) {
        cat.scores[category] = Number.isFinite(Number(cat.out_min)) ? Number(cat.out_min) : 1;
      }
    });
  }
}

function syncCategoricalCategoriesInTree(node) {
  if (!node) return;
  if (Array.isArray(node.children)) {
    node.children.forEach(syncCategoricalCategoriesInTree);
    return;
  }
  if (node.indicator?.type === "categorical") ensureCategoricalCategories(node);
}

function attachUiEvents() {
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;

    if (t.dataset.globalPath) {
      if (t.dataset.globalPath === "scoring.out_min" || t.dataset.globalPath === "scoring.out_max") {
        const prevMin = Number(state.config?.scoring?.out_min);
        const prevMax = Number(state.config?.scoring?.out_max);
        setByPath(state.config, t.dataset.globalPath, parseInputValue(t));
        applyGlobalScoreRange(prevMin, prevMax, state.config.scoring.out_min, state.config.scoring.out_max);
        return;
      }
      setByPath(state.config, t.dataset.globalPath, parseInputValue(t));
      return;
    }

    if (t.dataset.nodeUid && t.dataset.nodePath) {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      setByPath(info.node, t.dataset.nodePath, parseInputValue(t));
      if (t.dataset.nodePath === "indicator.type") {
        const { outMin, outMax } = getGlobalScoreRange();
        if (info.node.indicator.type === "numeric") {
          info.node.indicator.normalization = info.node.indicator.normalization || {
            method: "linear",
            direction: "high_worse",
            out_min: outMin,
            out_max: outMax,
          };
          delete info.node.indicator.categorical;
        } else {
          info.node.indicator.categorical = info.node.indicator.categorical || {
            mode: "explicit_scores",
            scores: {},
            out_min: outMin,
            out_max: outMax,
            categories: [],
            comparisons: [],
          };
          delete info.node.indicator.normalization;
          ensureCategoricalCategories(info.node);
        }
      }
      if (t.dataset.nodePath === "indicator.column" && info.node.indicator?.type === "categorical") {
        ensureCategoricalCategories(info.node);
      }
      if (t.dataset.rerender === "1") {
        renderEditors();
        openNodeEditor(info.node);
      }
      if (nodeModalEl?.classList.contains("open")) updateModalPlots();
      return;
    }

    if (t.dataset.catKind && t.dataset.nodeUid) {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      const cat = info.node.indicator.categorical;
      if (t.dataset.catKind === "categories") {
        cat.categories = String(t.value)
          .split(",")
          .map((x) => x.trim())
          .filter((x) => x !== "");
        return;
      }
      if (t.dataset.catKind === "score-key" || t.dataset.catKind === "score-value") {
        const idx = Number(t.dataset.scoreIdx);
        updateExplicitScore(info.node, idx, t.dataset.catKind === "score-key" ? "key" : "value", t.value);
        return;
      }
      const pairIdx = Number(t.dataset.pairIdx);
      cat.comparisons = Array.isArray(cat.comparisons) ? cat.comparisons : [];
      while (cat.comparisons.length <= pairIdx) cat.comparisons.push(["", "", 1]);
      if (t.dataset.catKind === "pair-a") cat.comparisons[pairIdx][0] = t.value;
      if (t.dataset.catKind === "pair-b") cat.comparisons[pairIdx][1] = t.value;
      if (t.dataset.catKind === "pair-pref") cat.comparisons[pairIdx][2] = Number.isFinite(Number(t.value)) ? Number(t.value) : 1;
    }
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.dataset.nodeUid || t.dataset.globalPath || t.dataset.catKind) {
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) updateModalPlots();
    }
  });

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    const action = t.dataset.action;
    if (!action) return;

    if (action === "open-scoring-modal") {
      renderScoringModal(t.dataset.scoringView || "range");
      return;
    }

    if (action === "toggle-node") {
      const treeKey = t.dataset.treeKey;
      const uid = t.dataset.nodeUid;
      if (!treeKey || !uid) return;
      const ui = getTreeUi(treeKey);
      if (ui.expanded.has(uid)) ui.expanded.delete(uid);
      else ui.expanded.add(uid);
      renderEditors();
      return;
    }

    if (action === "add-group") {
      const parent = findNodeGlobal(t.dataset.parentUid);
      if (!parent || !Array.isArray(parent.node.children)) return;
      parent.node.children.push(makeGroupNode());
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(parent.node);
      return;
    }

    if (action === "add-leaf") {
      const parent = findNodeGlobal(t.dataset.parentUid);
      if (!parent || !Array.isArray(parent.node.children)) return;
      parent.node.children.push(makeLeafNode());
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(parent.node);
      return;
    }

    if (action === "delete-node") {
      const uid = t.dataset.nodeUid;
      if (!uid) return;
      if (deleteNodeByUid(uid)) renderEditors();
      return;
    }

    if (action === "delete-risk-input") {
      const idx = Number(t.dataset.riskIdx);
      if (!Number.isFinite(idx)) return;
      const inputs = getRiskInputs();
      if (idx < 0 || idx >= inputs.length) return;
      state.config.risk_aggregation.inputs.splice(idx, 1);
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor({ _uid: UI_UIDS.riskRoot });
      return;
    }

    if (action === "add-risk-source") {
      const source = t.dataset.source;
      if (!source) return;
      if (source === "hazard_exposure" && !state.config.hazard_exposure) createHazardExposureConfig();
      if (source === "computed:vulnerability_index") ensureTreeExists("vulnerability_tree");
      if (source === "computed:lack_of_coping_capacity_index") ensureTreeExists("lack_of_coping_capacity_tree");
      const defaultName =
        source === "hazard_exposure"
          ? "hazard_exposure"
          : source === "computed:vulnerability_index"
          ? "vulnerability"
          : source === "computed:lack_of_coping_capacity_index"
          ? "lack_of_coping_capacity"
          : source;
      if (addRiskInput(source, defaultName)) {
        renderEditors();
        if (nodeModalEl?.classList.contains("open")) openNodeEditor({ _uid: UI_UIDS.riskRoot });
      }
      return;
    }

    if (action === "add-risk-column") {
      const row = t.closest(".inline-row");
      const input = row?.querySelector("input[data-risk-column]");
      const col = String(input?.value || "").trim();
      if (!col) return;
      if (addRiskInput(`column:${col}`, `column:${col}`)) {
        if (input) input.value = "";
        renderEditors();
        if (nodeModalEl?.classList.contains("open")) openNodeEditor({ _uid: UI_UIDS.riskRoot });
      }
      return;
    }

    if (action === "create-hazard") {
      createHazardExposureConfig();
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor({ _uid: UI_UIDS.hazard });
      return;
    }

    if (action === "create-tree") {
      const treeKey = t.dataset.treeKey;
      if (!treeKey) return;
      ensureTreeExists(treeKey);
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(state.config[treeKey]);
      return;
    }

    if (action === "add-score-row") {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      const cat = info.node.indicator.categorical;
      cat.scores = cat.scores || {};
      let n = 1;
      let key = `cat_${n}`;
      while (cat.scores[key] !== undefined) {
        n += 1;
        key = `cat_${n}`;
      }
      cat.scores[key] = Number.isFinite(Number(cat.out_min)) ? Number(cat.out_min) : 1;
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(info.node);
      return;
    }

    if (action === "reset-risk-categories") {
      const scoring = state.config?.scoring;
      if (!scoring) return;
      scoring.categories = buildDefaultRiskCategories(scoring.out_min, scoring.out_max);
      renderEditors();
      return;
    }

    if (action === "add-risk-category") {
      const scoring = state.config?.scoring;
      if (!scoring) return;
      const categories = Array.isArray(scoring.categories) ? scoring.categories : [];
      const last = categories[categories.length - 1];
      const fallbackMin = Number(scoring.out_min);
      const fallbackMax = Number(scoring.out_max);
      categories.push({
        label: `Risk Category ${categories.length + 1}`,
        min: Number.isFinite(Number(last?.max)) ? Number(last.max) : fallbackMin,
        max: fallbackMax,
      });
      scoring.categories = categories;
      renderEditors();
      return;
    }

    if (action === "remove-risk-category") {
      const idx = Number(t.dataset.categoryIdx);
      const categories = Array.isArray(state.config?.scoring?.categories) ? state.config.scoring.categories : [];
      if (!Number.isFinite(idx) || idx < 0 || idx >= categories.length) return;
      categories.splice(idx, 1);
      renderEditors();
      return;
    }

    if (action === "remove-score-row") {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      const entries = Object.entries(info.node.indicator.categorical.scores || {});
      const idx = Number(t.dataset.scoreIdx);
      entries.splice(idx, 1);
      const next = {};
      entries.forEach(([k, v]) => {
        if (String(k).trim() !== "") next[k] = Number(v);
      });
      info.node.indicator.categorical.scores = next;
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(info.node);
      return;
    }

    if (action === "add-pair-row") {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      const cat = info.node.indicator.categorical;
      cat.comparisons = Array.isArray(cat.comparisons) ? cat.comparisons : [];
      cat.comparisons.push(["", "", 1]);
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(info.node);
      return;
    }

    if (action === "remove-pair-row") {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      const cat = info.node.indicator.categorical;
      const idx = Number(t.dataset.pairIdx);
      cat.comparisons = Array.isArray(cat.comparisons) ? cat.comparisons : [];
      cat.comparisons.splice(idx, 1);
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(info.node);
      return;
    }

    if (action === "refresh-categorical-categories") {
      const info = findNodeGlobal(t.dataset.nodeUid);
      if (!info) return;
      ensureCategoricalCategories(info.node);
      renderEditors();
      if (nodeModalEl?.classList.contains("open")) openNodeEditor(info.node);
      return;
    }
  });

  document.addEventListener("dragstart", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest("input,select,button,textarea")) return;
    const card = target.closest(".tree-row");
    if (!card || card.dataset.draggable !== "1") return;
    state.dragUid = card.dataset.nodeUid;
    if (e.dataTransfer) {
      e.dataTransfer.setData("text/plain", state.dragUid);
      e.dataTransfer.effectAllowed = "move";
    }
  });

  document.addEventListener("dragend", () => {
    state.dragUid = null;
    document.querySelectorAll(".drop-zone.active").forEach((el) => el.classList.remove("active"));
  });

  document.addEventListener("dragover", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const zone = target.closest(".drop-zone");
    if (!zone || !state.dragUid) return;
    e.preventDefault();
    zone.classList.add("active");
  });

  document.addEventListener("dragleave", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const zone = target.closest(".drop-zone");
    if (!zone) return;
    zone.classList.remove("active");
  });

  document.addEventListener("drop", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const zone = target.closest(".drop-zone");
    if (!zone || !state.dragUid) return;
    e.preventDefault();
    zone.classList.remove("active");
    const parentUid = zone.dataset.dropParent;
    const index = Number(zone.dataset.dropIndex);
    if (moveNode(state.dragUid, parentUid, index)) renderEditors();
    state.dragUid = null;
  });
}

loadDefaultBtn.addEventListener("click", loadDefaultConfig);
shapeFileEl?.addEventListener("change", () => {
  loadSelectedGeojsonColumns();
});
runBtn.addEventListener("click", runCalculation);
if (downloadBtn) downloadBtn.addEventListener("click", downloadGeojson);
if (downloadResultsBtn) downloadResultsBtn.addEventListener("click", downloadGeojson);
if (nodeModalCloseEl) nodeModalCloseEl.addEventListener("click", closeNodeEditor);
if (nodeModalEl) {
  nodeModalEl.addEventListener("click", (e) => {
    if (e.target === nodeModalEl) closeNodeEditor();
  });
}
if (scoringModalCloseEl) scoringModalCloseEl.addEventListener("click", closeScoringModal);
if (scoringModalEl) {
  scoringModalEl.addEventListener("click", (e) => {
    if (e.target === scoringModalEl) closeScoringModal();
  });
}
if (nodeModalDeleteEl) {
  nodeModalDeleteEl.addEventListener("click", () => {
    const uid = nodeModalDeleteEl.dataset.deleteUid;
    if (!uid) return;
    if (!deleteNodeByUid(uid)) return;
    closeNodeEditor();
    renderEditors();
  });
}
if (editInputsBtn) {
  editInputsBtn.addEventListener("click", () => {
    if (treePanelEl) treePanelEl.open = true;
    treePanelEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    setMode("inputs");
    showToast("Editing inputs.");
  });
}
attachUiEvents();
attachSplitter();

loadDefaultConfig();
setMode("inputs");
