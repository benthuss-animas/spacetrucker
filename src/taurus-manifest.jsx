import { useState, useEffect, useRef, useMemo, useCallback, Fragment } from "react";

// ---- Ship registry ----
// Each ship is one stackable "main" hold plus an optional flat "shielded" hold.
// Dimensions are in cells; 1 cell = 1 SCU. main = { cols(width), rows(length), layers(height) }.
//   Taurus  — main 14 long × 4 wide × 3 high (168) + shielded 3×2 (6) = 174 SCU
//   Argo RAFT — main 12 long × 8 wide × 2 high (192), no shielded hold
// (Taurus geometry derived from the sc-cargo.space grid viewer.)
const SHIPS = {
  taurus: {
    id: "taurus",
    name: "RSI Constellation Taurus",
    accent: "RSI",
    title: "Constellation Taurus",
    main: { cols: 4, rows: 14, layers: 3 },
    shield: { cols: 2, rows: 3 },
  },
  raft: {
    id: "raft",
    name: "Argo RAFT",
    accent: "ARGO",
    title: "RAFT",
    main: { cols: 8, rows: 12, layers: 2 },
    shield: null,
  },
  hermes: {
    id: "hermes",
    name: "RSI Hermes",
    accent: "RSI",
    title: "Hermes",
    // aisle: visual-only center gap before this column (splits the deck into two
    // lanes like the real ship). Capacity is unchanged — all 8×12×3 cells are usable.
    main: { cols: 8, rows: 12, layers: 3, aisle: 4 },
    shield: null,
  },
};
const SHIP_IDS = Object.keys(SHIPS);
const DEFAULT_SHIP = "taurus";

// Derive every geometry constant + index helper for one ship. Cell indices are a
// flat integer: main cells 0..(mainTotal-1), shielded cells mainTotal..(capacity-1).
function makeGeo(ship) {
  const main = ship.main;
  const shield = ship.shield;
  const mainPerLayer = main.cols * main.rows;
  const mainTotal = mainPerLayer * main.layers;
  const shieldTotal = shield ? shield.cols * shield.rows : 0;
  const shieldBase = mainTotal;
  const capacity = mainTotal + shieldTotal;

  // floor → ... → top
  const layerLabels = Array.from({ length: main.layers }, (_, i) =>
    i === 0 ? "FLOOR" : i === main.layers - 1 ? "TOP" : main.layers > 3 ? `MID${i}` : "MID"
  );

  const mainIdx = (layer, row, col) => layer * mainPerLayer + row * main.cols + col;
  const shieldIdx = (row, col) => shieldBase + row * shield.cols + col;

  function decodeIdx(idx) {
    if (shield && idx >= shieldBase) {
      const i = idx - shieldBase;
      return { grid: "shield", layer: 0, row: Math.floor(i / shield.cols), col: i % shield.cols };
    }
    const layer = Math.floor(idx / mainPerLayer);
    const i = idx % mainPerLayer;
    return { grid: "main", layer, row: Math.floor(i / main.cols), col: i % main.cols };
  }

  // All cell indices a box occupies. Returns null if out of bounds.
  function boxCellIndices(box) {
    const [lenRaw, widRaw, h] = BOX_DIMS[box.size];
    const len = box.rot ? widRaw : lenRaw;
    const wid = box.rot ? lenRaw : widRaw;
    const out = [];
    if (box.grid === "shield") {
      if (!shield || h > 1) return null;
      if (box.row + len > shield.rows || box.col + wid > shield.cols) return null;
      for (let r = 0; r < len; r++)
        for (let c = 0; c < wid; c++) out.push(shieldIdx(box.row + r, box.col + c));
      return out;
    }
    if (box.layer + h > main.layers) return null;
    if (box.row + len > main.rows || box.col + wid > main.cols) return null;
    for (let l = 0; l < h; l++)
      for (let r = 0; r < len; r++)
        for (let c = 0; c < wid; c++)
          out.push(mainIdx(box.layer + l, box.row + r, box.col + c));
    return out;
  }

  // A main-hold cell is supported if it's on the floor, or has cargo directly
  // beneath it (the game requires stacks to rest on cargo below). Shield is flat.
  function cellSupported(idx, occMap) {
    const d = decodeIdx(idx);
    if (d.grid === "shield" || d.layer === 0) return true;
    return !!occMap[mainIdx(d.layer - 1, d.row, d.col)];
  }

  return {
    ship, main, shield, mainPerLayer, mainTotal, shieldTotal, shieldBase, capacity,
    layerLabels, mainIdx, shieldIdx, decodeIdx, boxCellIndices, cellSupported,
  };
}

// Standard container dims in cells: [length(rows), width(cols), height(layers)]
const BOX_DIMS = {
  1: [1, 1, 1],
  2: [2, 1, 1],
  4: [2, 2, 1],
  8: [2, 2, 2],
  16: [4, 2, 2],
  24: [6, 2, 2],
  32: [8, 2, 2],
};
const BOX_SIZES = [1, 2, 4, 8, 16, 24, 32];

// Colors assigned to destinations (stops) by route order.
const DEST_COLORS = [
  "#4FC3F7", "#E57BD8", "#7ED491", "#F2A33C",
  "#EF6A5A", "#9D8CFF", "#E8D44D", "#4ED8C3",
  "#F08FB0", "#8AD7F0", "#C0E66A", "#FFB066",
];

const STORAGE_KEY = "sc-cargo-manifest-dest-v1"; // { activeShip, ships: { [id]: {contracts, cells, boxes, route} } }

// Common hauling drop-off locations. Free text is always allowed for anything missing.
const LOCATIONS = [
  // Stanton — cities
  "Lorville", "Area18", "New Babbage", "Orison",
  // Stanton — orbital stations
  "Everus Harbor", "Baijini Point", "Port Tressler", "Seraphim Station", "Grim HEX",
  // Stanton — Lagrange stations
  "HUR-L1", "HUR-L2", "HUR-L3", "HUR-L4", "HUR-L5",
  "CRU-L1", "CRU-L4", "CRU-L5",
  "ARC-L1", "ARC-L2", "ARC-L3", "ARC-L4", "ARC-L5",
  "MIC-L1", "MIC-L2", "MIC-L5",
  // Stanton — jump point gateways
  "Stanton Gateway", "Pyro Gateway", "Terra Gateway", "Magnus Gateway",
  // Hurston distribution centers
  "Covalex Distribution Centre S1DC06", "HDPC-Cassillo", "HDPC-Farnesway",
  "Sakura Sun Magnolia Workcenter", "Greycat Stanton I Production Complex-A",
  "Dupree Industrial Manufacturing Facility",
  // microTech distribution centers
  "Covalex Distribution Centre S4DC05", "Greycat Stanton IV Production Complex-A",
  "microTech Logistics Depot S4LD01", "microTech Logistics Depot S4LD13",
  "Sakura Sun Goldenrod Workcenter",
  // Pyro
  "Ruin Station", "Checkmate Station", "Patch City", "Orbituary", "Gaslight",
  "Megumi Refueling", "Rod's Fuel 'N Supplies", "Starlight Service Station",
  "Dudley & Daughters", "Endgame",
  // Nyx
  "Levski",
];

const COMMODITIES = [
  "Agricium", "Agricultural Supplies", "Aluminum", "Astatine", "Beryl", "Bexalite",
  "Borase", "Carbon", "Chlorine", "Cobalt", "Construction Materials", "Copper",
  "Corundum", "Cryopods", "Diamond", "Distilled Spirits", "Fluorine", "Gold",
  "Helium", "Hephaestanite", "Hydrogen", "Iodine", "Iron", "Laranite",
  "Medical Supplies", "Mercury", "Pressurized Ice", "Processed Food", "Quantainium",
  "Quartz", "Recycled Material Composite", "Scrap", "Ship Ammunition", "Silicon",
  "Stims", "Taranite", "Tin", "Titanium", "Tungsten", "Waste",
];

const C = {
  hull: "#0C1117",
  panel: "#151C25",
  panelEdge: "#232E3C",
  steel: "#8FA3B8",
  bright: "#E8EFF6",
  amber: "#F2A33C",
  red: "#EF6A5A",
};

// Desktop grid zoom: grid renders at GRID_BASE_WIDTH * zoom px wide.
const GRID_BASE_WIDTH = 225;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.25;

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

// ---- destination helpers ----
// A destination is identified by its location name, case-insensitively, so the
// same drop-off across different contracts aggregates into one stop.
function destKey(loc) {
  return (loc || "").trim().toLowerCase();
}
// Preferred display spelling: an exact match in LOCATIONS, else the given text.
function canonicalName(loc) {
  const t = (loc || "").trim();
  const hit = LOCATIONS.find((l) => l.toLowerCase() === t.toLowerCase());
  return hit || t;
}
// short uppercase code for a commodity name, e.g. "Medical Supplies" -> "MED".
function commodityCode(name) {
  if (!name) return null;
  return name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || null;
}
// Small circular stop-number badge drawn on placed cargo.
function destBadge(n) {
  return (
    <span
      style={{
        fontSize: 9,
        fontWeight: 700,
        color: "rgba(0,0,0,0.85)",
        background: "rgba(255,255,255,0.55)",
        border: "1px solid rgba(0,0,0,0.6)",
        borderRadius: "50%",
        minWidth: 14,
        height: 14,
        padding: "0 2px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        lineHeight: 1,
        pointerEvents: "none",
      }}
    >
      {n}
    </span>
  );
}

// One delivery: a commodity + SCU going from an optional pickup to a drop-off.
function emptyDelivery() {
  return { id: uid(), commodity: "", scu: 0, pickup: "", dest: "", delivered: false };
}
function normalizeContract(c) {
  const deliveries = (c.deliveries || []).map((d) => ({
    id: d.id || uid(),
    commodity: d.commodity || "",
    scu: parseInt(d.scu, 10) || 0,
    pickup: d.pickup || "",
    dest: d.dest || "",
    delivered: !!d.delivered,
  }));
  return {
    id: c.id || uid(),
    name: c.name || "",
    deliveries: deliveries.length ? deliveries : [emptyDelivery()],
  };
}

// Normalize one saved ship blob into in-memory shape. Detailed fields
// ({contracts, cells, boxes, route}) plus the free-form mode + manifest.
// maxLayers clamps free-form cell heights to the ship's main hold height.
function hydrate(data, maxLayers) {
  const contracts = (data.contracts || []).map(normalizeContract);
  const cells = {};
  for (const [k, v] of Object.entries(data.cells || {}))
    cells[k] = typeof v === "string" ? { dest: v } : { dest: v.dest };
  const boxes = (data.boxes || []).map((b) => ({ ...b }));
  const route = Array.isArray(data.route) ? data.route.slice() : [];
  const mode = data.mode === "free" ? "free" : "detailed";
  const cap = maxLayers || 99;
  const free = data.free || {};
  const ffStops = (free.stops || [])
    .map((s) =>
      typeof s === "string"
        ? { key: destKey(s), name: canonicalName(s) }
        : { key: s.key || destKey(s.name), name: s.name || canonicalName(s.key) }
    )
    .filter((s) => s.key);
  const ffCells = {};
  for (const [k, v] of Object.entries(free.cells || {})) {
    if (!v || !v.dest) continue;
    const h = Math.max(1, Math.min(cap, parseInt(v.height, 10) || 1));
    ffCells[k] = { dest: v.dest, height: h };
  }
  return { contracts, cells, boxes, route, mode, free: { stops: ffStops, cells: ffCells } };
}

// A single editable delivery: commodity + SCU, pickup → drop-off. Used by the
// add-contract form and the inline editor.
function DeliveryRow({ d, i, onChange, onRemove, removeDisabled }) {
  return (
    <div
      style={{
        border: `1px solid ${C.panelEdge}`,
        borderRadius: 2,
        padding: 6,
        display: "grid",
        gap: 6,
      }}
    >
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <span style={{ ...stopNumStyle, width: 20, height: 20 }}>{i + 1}</span>
        <div style={{ flex: "1 1 auto" }}>
          <AutocompleteInput
            value={d.commodity}
            placeholder="Commodity"
            options={COMMODITIES}
            onChange={(v) => onChange({ commodity: v })}
          />
        </div>
        <input
          value={d.scu || ""}
          placeholder="SCU"
          inputMode="numeric"
          onChange={(e) => onChange({ scu: e.target.value.replace(/\D/g, "") })}
          style={{ ...inputStyle, width: 64, flex: "0 0 auto" }}
        />
        <button
          onClick={onRemove}
          disabled={removeDisabled}
          style={rowDelBtn(removeDisabled)}
          title="Remove delivery"
        >
          ×
        </button>
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <div style={{ flex: "1 1 auto" }}>
          <AutocompleteInput
            value={d.pickup}
            placeholder="Pickup (optional)"
            options={LOCATIONS}
            onChange={(v) => onChange({ pickup: v })}
          />
        </div>
        <span style={{ color: C.steel, fontWeight: 700 }}>→</span>
        <div style={{ flex: "1 1 auto" }}>
          <AutocompleteInput
            value={d.dest}
            placeholder="Drop-off"
            options={LOCATIONS}
            onChange={(v) => onChange({ dest: v })}
          />
        </div>
      </div>
    </div>
  );
}

export default function TaurusManifest() {
  const [shipId, setShipId] = useState(DEFAULT_SHIP);
  const [contracts, setContracts] = useState([]);
  const [cells, setCells] = useState({}); // freehand: { cellIndex: { dest } }
  const [boxes, setBoxes] = useState([]); // stamped: {id, dest, size, rot, grid, layer, row, col}
  const [route, setRoute] = useState([]); // ordered destKeys (the unload sequence)
  // ---- free-form mode (separate, lighter manifest, per ship) ----
  const [manifestMode, setManifestMode] = useState("detailed"); // "detailed" | "free"
  const [ffStops, setFfStops] = useState([]); // ordered [{ key, name }] — index = color/number
  const [ffCells, setFfCells] = useState({}); // { flatIdx(row*cols+col): { dest, height } }
  const [ffSelected, setFfSelected] = useState(null); // active stop (key) for the brush
  const [ffHeight, setFfHeight] = useState(1); // brush stack height
  const [ffMode, setFfMode] = useState("paint"); // "paint" | "erase"
  const [ffStopInput, setFfStopInput] = useState(""); // add-stop field text
  // saved manifests for the ships that aren't the active one.
  const shipStore = useRef({});
  const [selectedDest, setSelectedDest] = useState(null); // active stop (destKey) for placements
  const [editingId, setEditingId] = useState(null); // contract being inline-edited
  const [layer, setLayer] = useState(0); // 0..n main, n = shielded
  const [mode, setMode] = useState("paint"); // "paint" | "box" | "erase"
  const [boxSize, setBoxSize] = useState(4);
  const [boxRot, setBoxRot] = useState(false);
  const [hoverIdx, setHoverIdx] = useState(null); // cell under pointer (box-stamp preview)
  const [placeMsg, setPlaceMsg] = useState(null);
  const [form, setForm] = useState({ name: "", deliveries: [emptyDelivery()] });
  const [showForm, setShowForm] = useState(false);
  const [showContracts, setShowContracts] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia("(min-width: 900px)").matches
  );

  // ---- active-ship geometry ----
  const geo = useMemo(() => makeGeo(SHIPS[shipId] || SHIPS[DEFAULT_SHIP]), [shipId]);
  const {
    main: MAIN, shield: SHIELD, mainPerLayer: MAIN_PER_LAYER, shieldBase: SHIELD_BASE,
    shieldTotal: SHIELD_TOTAL, capacity: CAPACITY, layerLabels: LAYER_LABELS,
    mainIdx, shieldIdx, decodeIdx, boxCellIndices, cellSupported,
  } = geo;
  const deckLayers = MAIN.layers;
  const hasShield = !!SHIELD;
  const shieldTabIdx = hasShield ? deckLayers : -1; // layer value that selects the shielded hold

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px)");
    const onChange = (e) => setIsDesktop(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const dragRef = useRef({ active: false, erase: false });
  const saveTimer = useRef(null);
  const msgTimer = useRef(null);
  const [armed, setArmed] = useState(null); // "reset" | "rm-<contractId>"
  const armTimer = useRef(null);

  function arm(key) {
    setArmed(key);
    if (armTimer.current) clearTimeout(armTimer.current);
    armTimer.current = setTimeout(() => setArmed(null), 3000);
  }

  function applyShipData(id, d) {
    setShipId(id);
    setContracts(d.contracts);
    setCells(d.cells);
    setBoxes(d.boxes);
    setRoute(d.route);
    setManifestMode(d.mode || "detailed");
    setFfStops(d.free?.stops || []);
    setFfCells(d.free?.cells || {});
  }

  // ---- load / save ----
  useEffect(() => {
    const empty = () => ({
      contracts: [], cells: {}, boxes: [], route: [],
      mode: "detailed", free: { stops: [], cells: {} },
    });
    (async () => {
      try {
        const result = await window.storage.get(STORAGE_KEY);
        if (result && result.value) {
          const data = JSON.parse(result.value);
          const saved = data.ships || {};
          const store = {};
          for (const id of SHIP_IDS)
            store[id] = saved[id] ? hydrate(saved[id], SHIPS[id].main.layers) : empty();
          shipStore.current = store;
          const active = SHIPS[data.activeShip] ? data.activeShip : DEFAULT_SHIP;
          applyShipData(active, store[active]);
        }
      } catch (e) {
        // no saved manifest yet
      }
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        const blob = {
          contracts, cells, boxes, route,
          mode: manifestMode,
          free: { stops: ffStops, cells: ffCells },
        };
        const ships = { ...shipStore.current, [shipId]: blob };
        await window.storage.set(STORAGE_KEY, JSON.stringify({ activeShip: shipId, ships }));
      } catch (e) {
        console.error("Save failed", e);
      }
    }, 500);
    return () => clearTimeout(saveTimer.current);
  }, [contracts, cells, boxes, route, manifestMode, ffStops, ffCells, shipId, loaded]);

  // switch the active ship: stash the current manifest, load the target's.
  function switchShip(nextId) {
    if (nextId === shipId || !SHIPS[nextId]) return;
    shipStore.current = {
      ...shipStore.current,
      [shipId]: {
        contracts, cells, boxes, route,
        mode: manifestMode,
        free: { stops: ffStops, cells: ffCells },
      },
    };
    const next =
      shipStore.current[nextId] || {
        contracts: [], cells: {}, boxes: [], route: [],
        mode: "detailed", free: { stops: [], cells: {} },
      };
    setContracts(next.contracts);
    setCells(next.cells);
    setBoxes(next.boxes);
    setRoute(next.route);
    setManifestMode(next.mode || "detailed");
    setFfStops(next.free?.stops || []);
    setFfCells(next.free?.cells || {});
    setShipId(nextId);
    setSelectedDest(null);
    setEditingId(null);
    setLayer(0);
    setMode("paint");
    setHoverIdx(null);
    setArmed(null);
    setShowForm(false);
    setFfSelected(null);
    setFfMode("paint");
    setFfHeight(1);
  }

  // toggle the active manifest mode; clear transient selections in both modes.
  function switchManifestMode(next) {
    if (next === manifestMode) return;
    setManifestMode(next);
    setArmed(null);
    setSelectedDest(null);
    setHoverIdx(null);
    setFfSelected(null);
  }

  function flash(msg) {
    setPlaceMsg(msg);
    if (msgTimer.current) clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => setPlaceMsg(null), 1800);
  }

  // ---- aggregate deliveries into global destinations (stops) ----
  // key -> { key, name, totalScu, commodities: {commodity: scu}, contractIds: Set }
  const destAgg = useMemo(() => {
    const map = {};
    for (const c of contracts) {
      for (const d of c.deliveries) {
        if (d.delivered) continue;
        const loc = (d.dest || "").trim();
        if (!loc) continue;
        const scu = parseInt(d.scu, 10) || 0;
        if (scu <= 0) continue;
        const key = destKey(loc);
        if (!map[key])
          map[key] = { key, name: canonicalName(loc), totalScu: 0, commodities: {}, contractIds: new Set() };
        map[key].totalScu += scu;
        const com = (d.commodity || "").trim() || "Unspecified";
        map[key].commodities[com] = (map[key].commodities[com] || 0) + scu;
        map[key].contractIds.add(c.id);
      }
    }
    return map;
  }, [contracts]);

  // keep the route in sync with the live set of destinations (preserve order,
  // append new stops, drop ones that no longer exist).
  useEffect(() => {
    if (!loaded) return;
    setRoute((prev) => {
      const keys = Object.keys(destAgg);
      const kept = prev.filter((k) => keys.includes(k));
      const added = keys.filter((k) => !kept.includes(k));
      const next = [...kept, ...added];
      if (next.length === prev.length && next.every((k, i) => k === prev[i])) return prev;
      return next;
    });
  }, [destAgg, loaded]);

  // ---- combined occupancy: cellIdx -> { dest, boxId, size, anchor } ----
  const occ = useMemo(() => {
    const map = {};
    for (const [k, v] of Object.entries(cells)) {
      map[k] = { dest: v.dest ?? null, boxId: null };
    }
    for (const b of boxes) {
      const idxs = boxCellIndices(b);
      if (!idxs) continue;
      const perLayerMin = {};
      for (const i of idxs) {
        const d = decodeIdx(i);
        if (perLayerMin[d.layer] === undefined || i < perLayerMin[d.layer])
          perLayerMin[d.layer] = i;
      }
      const anchors = new Set(Object.values(perLayerMin));
      for (const i of idxs) {
        map[i] = { dest: b.dest ?? null, boxId: b.id, size: b.size, anchor: anchors.has(i) };
      }
    }
    return map;
  }, [cells, boxes, geo]);

  const totalAllocated = Object.keys(occ).length;

  // SCU placed on the deck per destination key.
  const placedByDest = useMemo(() => {
    const m = {};
    for (const o of Object.values(occ)) if (o.dest) m[o.dest] = (m[o.dest] || 0) + 1;
    return m;
  }, [occ]);

  // ordered, colored destination list (the route)
  const destinations = useMemo(
    () =>
      route
        .map((key, i) => {
          const agg = destAgg[key];
          if (!agg) return null;
          return {
            ...agg,
            ord: i + 1,
            color: DEST_COLORS[i % DEST_COLORS.length],
            placed: placedByDest[key] || 0,
          };
        })
        .filter(Boolean),
    [route, destAgg, placedByDest]
  );
  const destByKey = useMemo(
    () => Object.fromEntries(destinations.map((d) => [d.key, d])),
    [destinations]
  );

  // drop a brush selection that no longer points at a live stop
  useEffect(() => {
    if (selectedDest && !destByKey[selectedDest]) setSelectedDest(null);
  }, [selectedDest, destByKey]);

  const selDest = selectedDest ? destByKey[selectedDest] : null;
  const totalCargo = destinations.reduce((s, d) => s + d.totalScu, 0);

  // ---- free-form derived data ----
  // Free-form uses the main hold only; one flat top-down cell = a stack `height` tall.
  const FF_CAP = geo.mainTotal; // SCU capacity (cols × rows × layers)
  const FF_MAX_H = MAIN.layers; // tallest stack the hold allows

  // SCU placed (sum of heights) per stop key.
  const ffPlacedByDest = useMemo(() => {
    const m = {};
    for (const v of Object.values(ffCells)) m[v.dest] = (m[v.dest] || 0) + (v.height || 1);
    return m;
  }, [ffCells]);
  const ffTotalPlaced = useMemo(
    () => Object.values(ffPlacedByDest).reduce((s, n) => s + n, 0),
    [ffPlacedByDest]
  );

  // ordered, colored free-form stop list (index = color/number, like `destinations`).
  const ffDestinations = useMemo(
    () =>
      ffStops.map((s, i) => ({
        ...s,
        ord: i + 1,
        color: DEST_COLORS[i % DEST_COLORS.length],
        placed: ffPlacedByDest[s.key] || 0,
      })),
    [ffStops, ffPlacedByDest]
  );
  const ffDestByKey = useMemo(
    () => Object.fromEntries(ffDestinations.map((d) => [d.key, d])),
    [ffDestinations]
  );
  const ffSel = ffSelected ? ffDestByKey[ffSelected] : null;

  // drop a free-form brush selection that no longer points at a live stop
  useEffect(() => {
    if (ffSelected && !ffDestByKey[ffSelected]) setFfSelected(null);
  }, [ffSelected, ffDestByKey]);
  // keep the brush height within the active ship's hold
  useEffect(() => {
    setFfHeight((h) => Math.min(h, FF_MAX_H));
  }, [FF_MAX_H]);

  // ---- free-form actions ----
  function addFreeStop(name) {
    const n = (name || "").trim();
    if (!n) return;
    const key = destKey(n);
    if (ffStops.some((s) => s.key === key)) {
      setFfSelected(key);
      return;
    }
    setFfStops((prev) => [...prev, { key, name: canonicalName(n) }]);
    setFfSelected(key);
  }
  function removeFreeStop(key) {
    setFfStops((prev) => prev.filter((s) => s.key !== key));
    setFfCells((prev) => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) if (v.dest !== key) next[k] = v;
      return next;
    });
    if (ffSelected === key) setFfSelected(null);
  }
  function moveFreeStop(key, dir) {
    setFfStops((prev) => {
      const i = prev.findIndex((s) => s.key === key);
      if (i < 0) return prev;
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }
  function clearFreeStopCells(key) {
    setFfCells((prev) => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) if (v.dest !== key) next[k] = v;
      return next;
    });
  }
  function selectFreeStop(key) {
    setFfSelected((cur) => (cur === key ? null : key));
  }
  function resetFree() {
    if (armed !== "ff-reset") {
      arm("ff-reset");
      return;
    }
    setArmed(null);
    setFfStops([]);
    setFfCells({});
    setFfSelected(null);
  }

  // paint / erase one flat top-down cell. Drag-over-own-cell erases, like `paintCell`.
  function paintFree(idx) {
    if (!ffSelected) return;
    const o = ffCells[idx];
    if (dragRef.current.erase) {
      if (o && o.dest === ffSelected)
        setFfCells((prev) => {
          const next = { ...prev };
          delete next[idx];
          return next;
        });
    } else {
      setFfCells((prev) => ({ ...prev, [idx]: { dest: ffSelected, height: ffHeight } }));
    }
  }
  function eraseFreeAt(idx) {
    if (!ffCells[idx]) return;
    setFfCells((prev) => {
      const next = { ...prev };
      delete next[idx];
      return next;
    });
  }
  function ffCellFromPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    if (el && el.dataset && el.dataset.ffIdx !== undefined) return parseInt(el.dataset.ffIdx, 10);
    return null;
  }
  function onFreePointerDown(e) {
    if (ffMode !== "erase" && !ffSelected) return;
    const idx = ffCellFromPoint(e.clientX, e.clientY);
    if (idx === null) return;
    if (ffMode === "erase") {
      dragRef.current.active = true;
      eraseFreeAt(idx);
      return;
    }
    const o = ffCells[idx];
    dragRef.current.active = true;
    dragRef.current.erase = !!(o && o.dest === ffSelected);
    paintFree(idx);
  }
  function onFreePointerMove(e) {
    if (!dragRef.current.active) return;
    const idx = ffCellFromPoint(e.clientX, e.clientY);
    if (idx === null) return;
    if (ffMode === "erase") eraseFreeAt(idx);
    else paintFree(idx);
  }

  // ---- contract form ----
  const formScu = form.deliveries.reduce((s, d) => s + (parseInt(d.scu, 10) || 0), 0);
  const formValid = form.deliveries.some(
    (d) => d.dest.trim() && (parseInt(d.scu, 10) || 0) > 0
  );

  function addContract() {
    if (!formValid) return;
    const deliveries = form.deliveries
      .filter((d) => d.dest.trim() && (parseInt(d.scu, 10) || 0) > 0)
      .map((d) => ({
        id: uid(),
        commodity: d.commodity.trim(),
        scu: parseInt(d.scu, 10) || 0,
        pickup: d.pickup.trim(),
        dest: d.dest.trim(),
        delivered: false,
      }));
    const c = {
      id: uid(),
      name: form.name.trim() || `Contract ${contracts.length + 1}`,
      deliveries,
    };
    setContracts((prev) => [...prev, c]);
    setForm({ name: "", deliveries: [emptyDelivery()] });
    setShowForm(false);
  }

  // ---- contract-form row editing ----
  const setFormDelivery = (i, patch) =>
    setForm((f) => ({
      ...f,
      deliveries: f.deliveries.map((d, j) => (j === i ? { ...d, ...patch } : d)),
    }));
  const addFormDelivery = () =>
    setForm((f) => ({ ...f, deliveries: [...f.deliveries, emptyDelivery()] }));
  const removeFormDelivery = (i) =>
    setForm((f) => ({
      ...f,
      deliveries: f.deliveries.length > 1 ? f.deliveries.filter((_, j) => j !== i) : f.deliveries,
    }));

  // ---- inline editing of an existing contract (live) ----
  const updateContract = (id, patch) =>
    setContracts((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const setContractDelivery = (id, i, patch) =>
    setContracts((prev) =>
      prev.map((c) =>
        c.id === id
          ? { ...c, deliveries: c.deliveries.map((d, j) => (j === i ? { ...d, ...patch } : d)) }
          : c
      )
    );
  const addContractDelivery = (id) =>
    setContracts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, deliveries: [...c.deliveries, emptyDelivery()] } : c))
    );
  const removeContractDelivery = (id, i) =>
    setContracts((prev) =>
      prev.map((c) =>
        c.id === id && c.deliveries.length > 1
          ? { ...c, deliveries: c.deliveries.filter((_, j) => j !== i) }
          : c
      )
    );

  function removeContract(id) {
    setContracts((prev) => prev.filter((c) => c.id !== id));
    if (editingId === id) setEditingId(null);
  }

  // toggle one delivery's delivered flag; clearing cargo is handled per-stop.
  function toggleDeliveryDone(id, i) {
    setContracts((prev) =>
      prev.map((c) =>
        c.id === id
          ? {
              ...c,
              deliveries: c.deliveries.map((d, j) =>
                j === i ? { ...d, delivered: !d.delivered } : d
              ),
            }
          : c
      )
    );
  }

  // ---- route / stop actions ----
  function selectStop(key) {
    setSelectedDest((cur) => (cur === key ? null : key));
  }

  function moveStop(key, dir) {
    setRoute((prev) => {
      const i = prev.indexOf(key);
      if (i < 0) return prev;
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  // mark a whole stop delivered: flag every delivery to it, clear its deck cargo.
  function deliverStop(key) {
    setContracts((prev) =>
      prev.map((c) => ({
        ...c,
        deliveries: c.deliveries.map((d) =>
          destKey(d.dest) === key ? { ...d, delivered: true } : d
        ),
      }))
    );
    setCells((prev) => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) if (v.dest !== key) next[k] = v;
      return next;
    });
    setBoxes((prev) => prev.filter((b) => b.dest !== key));
    if (selectedDest === key) setSelectedDest(null);
  }

  // clear just the placed cargo for a stop (leaves the contract intact)
  function clearStopCargo(key) {
    setCells((prev) => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) if (v.dest !== key) next[k] = v;
      return next;
    });
    setBoxes((prev) => prev.filter((b) => b.dest !== key));
  }

  function resetAll() {
    if (armed !== "reset") {
      arm("reset");
      return;
    }
    setArmed(null);
    setContracts([]);
    setCells({});
    setBoxes([]);
    setRoute([]);
    setSelectedDest(null);
  }

  // ---- placement ----
  function removeBox(boxId) {
    setBoxes((prev) => prev.filter((b) => b.id !== boxId));
  }

  function paintCell(idx) {
    if (!selectedDest) return;
    const o = occ[idx];
    if (dragRef.current.erase) {
      if (o && o.dest === selectedDest) {
        if (o.boxId) removeBox(o.boxId);
        else
          setCells((prev) => {
            const next = { ...prev };
            delete next[idx];
            return next;
          });
      }
    } else {
      if (o) return;
      if (!cellSupported(idx, occ)) {
        flash("Unsupported — cargo must rest on the floor or cargo below.");
        return;
      }
      setCells((prev) => ({ ...prev, [idx]: { dest: selectedDest } }));
    }
  }

  function stampBox(idx) {
    if (!selectedDest) return;
    const o = occ[idx];
    if (o) {
      flash("Cell occupied — switch to ERASE to remove cargo.");
      return;
    }
    const d = decodeIdx(idx);
    const [lenRaw, widRaw, h] = BOX_DIMS[boxSize];
    const len = boxRot ? widRaw : lenRaw;
    const wid = boxRot ? lenRaw : widRaw;

    if (d.grid === "shield" && h > 1) {
      flash("Too tall for the shielded hold.");
      return;
    }
    if (d.grid === "main" && d.layer + h > MAIN.layers) {
      flash(`${boxSize} SCU is ${h} high — won't fit starting on ${LAYER_LABELS[d.layer]}.`);
      return;
    }

    const maxRow = (d.grid === "shield" ? SHIELD.rows : MAIN.rows) - len;
    const maxCol = (d.grid === "shield" ? SHIELD.cols : MAIN.cols) - wid;
    if (maxRow < 0 || maxCol < 0) {
      flash(`${boxSize} SCU footprint doesn't fit this hold${boxRot ? "" : " — try rotating"}.`);
      return;
    }
    const row = Math.min(d.row, maxRow);
    const col = Math.min(d.col, maxCol);

    const box = {
      id: uid(),
      dest: selectedDest,
      size: boxSize,
      rot: boxRot,
      grid: d.grid,
      layer: d.grid === "shield" ? 0 : d.layer,
      row,
      col,
    };
    const idxs = boxCellIndices(box);
    if (!idxs) {
      flash("Doesn't fit there.");
      return;
    }
    for (const i of idxs) {
      if (occ[i]) {
        flash("Collides with existing cargo.");
        return;
      }
    }
    if (box.grid === "main" && box.layer > 0) {
      const supported = idxs
        .filter((i) => decodeIdx(i).layer === box.layer)
        .every((i) => cellSupported(i, occ));
      if (!supported) {
        flash("Unsupported — the box must rest on cargo below.");
        return;
      }
    }
    setBoxes((prev) => [...prev, box]);
  }

  function eraseAt(idx) {
    const o = occ[idx];
    if (!o) return;
    if (o.boxId) removeBox(o.boxId);
    else
      setCells((prev) => {
        const next = { ...prev };
        delete next[idx];
        return next;
      });
  }

  function cellFromPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    if (el && el.dataset && el.dataset.idx !== undefined) {
      return parseInt(el.dataset.idx, 10);
    }
    return null;
  }

  function onGridPointerDown(e) {
    if (mode !== "erase" && !selectedDest) return;
    const idx = cellFromPoint(e.clientX, e.clientY);
    if (idx === null) return;
    if (mode === "box") {
      stampBox(idx);
      return;
    }
    if (mode === "erase") {
      dragRef.current.active = true;
      eraseAt(idx);
      return;
    }
    const o = occ[idx];
    dragRef.current.active = true;
    dragRef.current.erase = !!(o && o.dest === selectedDest);
    paintCell(idx);
  }

  function onGridPointerMove(e) {
    const idx = cellFromPoint(e.clientX, e.clientY);
    if (mode === "box") {
      setHoverIdx(idx);
      return;
    }
    if (!dragRef.current.active) return;
    if (idx === null) return;
    if (mode === "erase") eraseAt(idx);
    else paintCell(idx);
  }

  function endDrag() {
    dragRef.current.active = false;
  }

  useEffect(() => {
    window.addEventListener("pointerup", endDrag);
    return () => window.removeEventListener("pointerup", endDrag);
  }, []);

  const isShielded = hasShield && layer === shieldTabIdx;

  const layerScu = (ln) => {
    let count = 0;
    if (ln === shieldTabIdx) {
      for (let i = SHIELD_BASE; i < CAPACITY; i++) if (occ[i]) count++;
    } else {
      for (let i = ln * MAIN_PER_LAYER; i < (ln + 1) * MAIN_PER_LAYER; i++) if (occ[i]) count++;
    }
    return count;
  };

  const fpLen = boxRot ? BOX_DIMS[boxSize][1] : BOX_DIMS[boxSize][0];
  const fpWid = boxRot ? BOX_DIMS[boxSize][0] : BOX_DIMS[boxSize][1];
  const fpH = BOX_DIMS[boxSize][2];

  // ---- box-stamp hover ghost: footprint outline on the displayed layer ----
  const preview = useMemo(() => {
    if (mode !== "box" || !selectedDest || hoverIdx == null) return null;
    const d = decodeIdx(hoverIdx);
    if (isShielded ? d.grid !== "shield" : d.grid !== "main" || d.layer !== layer) return null;

    const [lenRaw, widRaw, h] = BOX_DIMS[boxSize];
    const len = boxRot ? widRaw : lenRaw;
    const wid = boxRot ? lenRaw : widRaw;
    const isShield = d.grid === "shield";
    const rows = isShield ? SHIELD.rows : MAIN.rows;
    const cols = isShield ? SHIELD.cols : MAIN.cols;
    const maxRow = rows - len;
    const maxCol = cols - wid;
    if (maxRow < 0 || maxCol < 0) return { map: {}, valid: false };

    const row = Math.min(d.row, maxRow);
    const col = Math.min(d.col, maxCol);
    let valid = true;
    if (isShield && h > 1) valid = false;
    if (!isShield && d.layer + h > MAIN.layers) valid = false;

    const box = { size: boxSize, rot: boxRot, grid: d.grid, layer: isShield ? 0 : d.layer, row, col };
    const idxs = boxCellIndices(box);
    if (!idxs) valid = false;
    else if (idxs.some((i) => occ[i])) valid = false;
    else if (
      !isShield &&
      d.layer > 0 &&
      !idxs.filter((i) => decodeIdx(i).layer === d.layer).every((i) => cellSupported(i, occ))
    )
      valid = false;

    const map = {};
    for (let r = 0; r < len; r++) {
      for (let c = 0; c < wid; c++) {
        const idx = isShield ? shieldIdx(row + r, col + c) : mainIdx(d.layer, row + r, col + c);
        map[idx] = {
          top: r === 0,
          bottom: r === len - 1,
          left: c === 0,
          right: c === wid - 1,
          anchor: r === 0 && c === 0,
        };
      }
    }
    return { map, valid };
  }, [mode, selectedDest, hoverIdx, boxSize, boxRot, layer, isShielded, occ, geo]);

  // ---- render one grid ----
  function renderGrid(cols, rows, baseOf, belowBaseOf) {
    const count = cols * rows;
    // Visual-only center aisle for the main grid (e.g. Hermes split deck). The gap
    // is inserted before column `aisle`; all cells remain usable so capacity is unchanged.
    const aisle = baseOf < SHIELD_BASE && MAIN.aisle > 0 && MAIN.aisle < cols ? MAIN.aisle : 0;
    return (
      <div
        onPointerDown={onGridPointerDown}
        onPointerMove={onGridPointerMove}
        onPointerLeave={() => setHoverIdx(null)}
        style={{
          touchAction:
            (mode === "paint" && selectedDest) || mode === "erase" ? "none" : "auto",
          display: "grid",
          gridTemplateColumns: aisle
            ? `repeat(${aisle}, 1fr) 20px repeat(${cols - aisle}, 1fr)`
            : `repeat(${cols}, 1fr)`,
          gap: 3,
          background: "#080C11",
          border: `1px solid ${C.panelEdge}`,
          borderRadius: isShielded ? 6 : "14px 14px 2px 2px",
          padding: 6,
          cursor: selectedDest || mode === "erase" ? "crosshair" : "default",
          userSelect: "none",
        }}
      >
        {Array.from({ length: count }, (_, i) => {
          const idx = baseOf + i;
          const o = occ[idx];
          const dst = o && o.dest ? destByKey[o.dest] : null;
          const color = dst ? dst.color : null;
          const dnum = dst ? dst.ord : null;
          const titleText = dst
            ? `Stop ${dst.ord} · ${dst.name}`
            : o
            ? "Placed (stop removed)"
            : undefined;
          const pv = preview && preview.map[idx];
          const pvColor = preview && (preview.valid ? C.amber : C.red);
          let ghost = null;
          if (!color && belowBaseOf !== null) {
            const below = occ[belowBaseOf + i];
            const belowDst = below && below.dest ? destByKey[below.dest] : null;
            if (belowDst) ghost = belowDst.color;
          }
          // column stack (floor -> top) for main grid cells
          const isMainGrid = baseOf < SHIELD_BASE;
          let stack = null;
          if (isMainGrid) {
            const row = Math.floor(i / cols);
            const col = i % cols;
            stack = Array.from({ length: deckLayers }, (_, l) => {
              const so = occ[mainIdx(l, row, col)];
              const sd = so && so.dest ? destByKey[so.dest] : null;
              return sd ? sd.color : null;
            });
            if (!stack.some(Boolean)) stack = null;
          }
          const cell = (
            <div
              key={idx}
              data-idx={idx}
              title={titleText}
              style={{
                aspectRatio: "1",
                position: "relative",
                background: color
                  ? color
                  : ghost
                  ? `repeating-linear-gradient(45deg, ${ghost}33 0 4px, transparent 4px 8px)`
                  : C.panel,
                opacity: color && selectedDest && o.dest !== selectedDest ? 0.45 : 1,
                border: color
                  ? o.boxId
                    ? "1px solid rgba(0,0,0,0.55)"
                    : "1px solid rgba(0,0,0,0.3)"
                  : `1px solid #1B232E`,
                borderRadius: 2,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {o && o.boxId && o.anchor
                ? dnum != null
                  ? destBadge(dnum)
                  : (
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 600,
                          color: "rgba(0,0,0,0.65)",
                          pointerEvents: "none",
                        }}
                      >
                        {o.size}
                      </span>
                    )
                : null}
              {o && !o.boxId && dnum != null && destBadge(dnum)}
              {stack && (
                <div
                  style={{
                    position: "absolute",
                    bottom: 2,
                    left: 2,
                    right: 2,
                    display: "flex",
                    gap: 2,
                    justifyContent: "center",
                    pointerEvents: "none",
                  }}
                >
                  {stack.map((sc, li) => (
                    <div
                      key={li}
                      style={{
                        flex: 1,
                        maxWidth: 10,
                        height: 3,
                        borderRadius: 1,
                        background: sc || "rgba(255,255,255,0.14)",
                        outline: sc ? "1px solid rgba(0,0,0,0.4)" : "none",
                      }}
                    />
                  ))}
                </div>
              )}
              {pv && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    pointerEvents: "none",
                    background: `${pvColor}22`,
                    borderTop: pv.top ? `2px solid ${pvColor}` : "none",
                    borderBottom: pv.bottom ? `2px solid ${pvColor}` : "none",
                    borderLeft: pv.left ? `2px solid ${pvColor}` : "none",
                    borderRight: pv.right ? `2px solid ${pvColor}` : "none",
                    borderRadius: 2,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: `0 0 6px ${pvColor}66 inset`,
                  }}
                >
                  {pv.anchor && (
                    <span style={{ fontSize: 10, fontWeight: 700, color: pvColor }}>{boxSize}</span>
                  )}
                </div>
              )}
            </div>
          );
          // Drop a transparent spacer after the last column before the aisle so the
          // deck reads as two lanes; it occupies the fixed gap track in each row.
          if (aisle && i % cols === aisle - 1) {
            return (
              <Fragment key={`row-${idx}`}>
                {cell}
                <div aria-hidden style={{ pointerEvents: "none" }} />
              </Fragment>
            );
          }
          return cell;
        })}
      </div>
    );
  }

  // ---- header (ship picker + title + subtitle + ship load bar) ----
  const ship = geo.ship;
  const isFree = manifestMode === "free";
  const tagline = isFree
    ? `Free-form · Main hold ${MAIN.cols}×${MAIN.rows}, stacks up to ${FF_MAX_H} high · ${FF_CAP} SCU`
    : hasShield
    ? `Cargo Manifest · Main ${MAIN.rows}×${MAIN.cols}×${MAIN.layers} · Shielded ${SHIELD_TOTAL} SCU`
    : `Cargo Manifest · Hold ${MAIN.cols}×${MAIN.rows}×${MAIN.layers} · ${CAPACITY} SCU`;
  // load bar + summary are mode-aware (detailed destinations vs free-form stops)
  const loadBars = isFree ? ffDestinations : destinations;
  const loadPlaced = isFree ? ffTotalPlaced : totalAllocated;
  const loadCap = isFree ? FF_CAP : CAPACITY;
  const headerInner = (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <span
          style={{
            fontFamily: "'Saira Condensed', sans-serif",
            fontWeight: 700,
            fontSize: 11,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            color: C.steel,
          }}
        >
          Ship
        </span>
        <select value={shipId} onChange={(e) => switchShip(e.target.value)} style={shipSelectStyle}>
          {SHIP_IDS.map((id) => (
            <option key={id} value={id}>
              {SHIPS[id].name}
            </option>
          ))}
        </select>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, marginBottom: 12 }}>
        {[
          ["detailed", "DETAILED"],
          ["free", "FREE-FORM"],
        ].map(([val, label]) => {
          const active = manifestMode === val;
          return (
            <button
              key={val}
              onClick={() => switchManifestMode(val)}
              style={{
                background: active ? C.amber : C.panel,
                color: active ? "#0C1117" : C.steel,
                border: `1px solid ${active ? C.amber : C.panelEdge}`,
                fontFamily: "'Saira Condensed', sans-serif",
                fontWeight: 700,
                fontSize: 12,
                letterSpacing: "0.12em",
                padding: "7px 0",
                borderRadius: 2,
                cursor: "pointer",
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div
        style={{
          fontFamily: "'Saira Condensed', sans-serif",
          fontWeight: 700,
          fontSize: 26,
          letterSpacing: "0.14em",
          lineHeight: 1,
          textTransform: "uppercase",
        }}
      >
        <span style={{ color: C.amber }}>{ship.accent}</span> {ship.title}
      </div>
      <div
        style={{
          fontSize: 11,
          color: C.steel,
          letterSpacing: "0.18em",
          textTransform: "uppercase",
          marginTop: 4,
        }}
      >
        {tagline}
      </div>

      <div style={{ marginTop: 12 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 12,
            color: C.steel,
            marginBottom: 4,
          }}
        >
          <span>SHIP LOAD</span>
          <span style={{ color: loadPlaced > loadCap ? C.red : C.bright }}>
            {loadPlaced} / {loadCap} SCU
          </span>
        </div>
        <div
          style={{
            height: 8,
            background: C.panel,
            border: `1px solid ${C.panelEdge}`,
            borderRadius: 2,
            overflow: "hidden",
            display: "flex",
          }}
        >
          {loadBars.map((d) => {
            if (!d.placed) return null;
            return (
              <div
                key={d.key}
                style={{ width: `${(d.placed / loadCap) * 100}%`, background: d.color, transition: "width 0.2s" }}
              />
            );
          })}
        </div>
        {isFree
          ? loadPlaced > 0 && (
              <div style={{ fontSize: 11, color: C.steel, marginTop: 4 }}>
                {ffDestinations.length} stop{ffDestinations.length === 1 ? "" : "s"} · {loadPlaced} SCU
                placed{loadPlaced > loadCap ? " — exceeds one load" : ""}
              </div>
            )
          : totalCargo > 0 && (
              <div style={{ fontSize: 11, color: C.steel, marginTop: 4 }}>
                {destinations.length} stop{destinations.length === 1 ? "" : "s"} · {totalCargo} SCU
                booked{totalCargo > CAPACITY ? " — exceeds one load" : ""}
              </div>
            )}
      </div>
    </>
  );

  // ---- placement-mode controls (paint / box stamp / erase) ----
  const renderModeButtons = (vertical) => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: vertical ? "1fr" : "1fr 1fr 1fr",
        gap: 4,
        marginBottom: vertical ? 0 : 8,
      }}
    >
      {[
        ["paint", "PAINT"],
        ["box", "BOX STAMP"],
        ["erase", "ERASE"],
      ].map(([val, label]) => {
        const active = mode === val;
        const activeColor = val === "erase" ? C.red : C.bright;
        return (
          <button
            key={val}
            onClick={() => setMode(val)}
            style={{
              background: active ? activeColor : C.panel,
              color: active ? "#0C1117" : val === "erase" ? C.red : C.steel,
              border: `1px solid ${active ? activeColor : C.panelEdge}`,
              fontFamily: "'Saira Condensed', sans-serif",
              fontWeight: 700,
              fontSize: 12,
              letterSpacing: "0.1em",
              padding: "8px 0",
              borderRadius: 2,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  // ---- box size + rotation controls ----
  const renderBoxControls = () => (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginBottom: 6 }}>
        {BOX_SIZES.map((s) => {
          const active = boxSize === s;
          return (
            <button
              key={s}
              onClick={() => setBoxSize(s)}
              style={{
                background: active ? C.amber : C.panel,
                color: active ? "#0C1117" : C.steel,
                border: `1px solid ${active ? C.amber : C.panelEdge}`,
                fontFamily: "'IBM Plex Mono', monospace",
                fontWeight: 600,
                fontSize: 12,
                padding: "7px 0",
                borderRadius: 2,
                cursor: "pointer",
              }}
            >
              {s}
            </button>
          );
        })}
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span style={{ fontSize: 11, color: C.steel }}>
          {boxSize} SCU · {fpLen} long × {fpWid} wide × {fpH} high
        </span>
        <button onClick={() => setBoxRot((r) => !r)} style={smallBtn(C.steel)}>
          Rotate ⟳
        </button>
      </div>
    </div>
  );

  // ---- floor / shielded selectors ----
  const layerTabIds = [...Array(deckLayers).keys()];
  if (hasShield) layerTabIds.push(shieldTabIdx);
  const renderLayerTabs = (vertical) => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: vertical
          ? "1fr"
          : [...Array(deckLayers).fill("1fr"), ...(hasShield ? ["1.4fr"] : [])].join(" "),
        gap: 4,
        marginBottom: vertical ? 0 : 10,
      }}
    >
      {layerTabIds.map((ln) => {
        const active = layer === ln;
        const label = ln === shieldTabIdx ? "SHIELDED" : LAYER_LABELS[ln];
        const used = layerScu(ln);
        const cap = ln === shieldTabIdx ? SHIELD_TOTAL : MAIN_PER_LAYER;
        return (
          <button
            key={ln}
            onClick={() => setLayer(ln)}
            style={{
              background: active ? C.amber : C.panel,
              color: active ? "#0C1117" : C.steel,
              border: `1px solid ${active ? C.amber : C.panelEdge}`,
              fontFamily: "'Saira Condensed', sans-serif",
              fontWeight: 700,
              fontSize: 11,
              letterSpacing: "0.08em",
              padding: "7px 2px",
              borderRadius: 2,
              cursor: "pointer",
              lineHeight: 1.3,
            }}
          >
            {label}
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, fontWeight: 400 }}>
              {used}/{cap}
            </div>
          </button>
        );
      })}
    </div>
  );

  // ---- grid zoom control (desktop) ----
  const renderZoomControl = () => {
    const zb = (disabled) => ({
      background: C.panel,
      color: disabled ? C.panelEdge : C.steel,
      border: `1px solid ${C.panelEdge}`,
      fontFamily: "'IBM Plex Mono', monospace",
      fontWeight: 600,
      fontSize: 16,
      lineHeight: 1,
      padding: "6px 0",
      borderRadius: 2,
      cursor: disabled ? "default" : "pointer",
    });
    return (
      <div>
        <div
          style={{
            fontSize: 11,
            color: C.steel,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            marginBottom: 4,
            textAlign: "center",
          }}
        >
          Grid Zoom
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1.4fr 1fr", gap: 4 }}>
          <button
            onClick={() => setZoom((z) => Math.max(ZOOM_MIN, +(z - ZOOM_STEP).toFixed(2)))}
            disabled={zoom <= ZOOM_MIN}
            style={zb(zoom <= ZOOM_MIN)}
          >
            −
          </button>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "'IBM Plex Mono', monospace",
              fontSize: 12,
              color: C.bright,
            }}
          >
            {Math.round(zoom * 100)}%
          </div>
          <button
            onClick={() => setZoom((z) => Math.min(ZOOM_MAX, +(z + ZOOM_STEP).toFixed(2)))}
            disabled={zoom >= ZOOM_MAX}
            style={zb(zoom >= ZOOM_MAX)}
          >
            +
          </button>
        </div>
      </div>
    );
  };

  // ---- the deck grid itself (FWD/AFT framing or shielded hold) ----
  const gridWidth = isDesktop ? GRID_BASE_WIDTH * zoom : undefined;
  const deckBody = !isShielded ? (
    <>
      <div
        style={{
          fontSize: 11,
          color: C.steel,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          textAlign: "center",
          marginBottom: 6,
        }}
      >
        FWD — load last-stop cargo deep
      </div>

      {renderGrid(
        MAIN.cols,
        MAIN.rows,
        layer * MAIN_PER_LAYER,
        layer > 0 ? (layer - 1) * MAIN_PER_LAYER : null
      )}

      <div
        style={{
          height: 16,
          marginTop: 4,
          borderRadius: "0 0 4px 4px",
          background: `repeating-linear-gradient(45deg, ${C.amber} 0 10px, #14181F 10px 20px)`,
          border: `1px solid ${C.panelEdge}`,
        }}
      />
      <div
        style={{
          fontSize: 11,
          color: C.amber,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          textAlign: "center",
          marginTop: 6,
        }}
      >
        AFT RAMP — first stop unloads here
      </div>
    </>
  ) : (
    <>
      <div
        style={{
          fontSize: 11,
          color: C.steel,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          textAlign: "center",
          marginBottom: 6,
        }}
      >
        Shielded hold — scan-resistant · {SHIELD_TOTAL} SCU
      </div>
      <div style={{ maxWidth: 140 * (isDesktop ? zoom : 1), margin: "0 auto" }}>
        {renderGrid(SHIELD.cols, SHIELD.rows, SHIELD_BASE, null)}
      </div>
    </>
  );

  // ---- status / hint line under the grid ----
  const statusLine = (
    <div
      style={{
        fontSize: 12,
        color: placeMsg ? C.red : C.steel,
        marginTop: 12,
        lineHeight: 1.5,
        textAlign: "center",
        minHeight: 36,
      }}
    >
      {placeMsg ? (
        placeMsg
      ) : mode === "erase" ? (
        <>
          <span style={{ color: C.red, fontWeight: 600 }}>Erasing</span> — tap or drag over any
          cargo. Hitting a stamped box removes the whole box, all layers.
        </>
      ) : selDest ? (
        <>
          {mode === "box" ? (
            <>
              Stamping {boxSize} SCU boxes for stop{" "}
              <span style={{ color: selDest.color, fontWeight: 600 }}>
                {selDest.ord} · {selDest.name}
              </span>{" "}
              — tap empty cells to place. Tall boxes auto-fill the layers above.
            </>
          ) : (
            <>
              Painting stop{" "}
              <span style={{ color: selDest.color, fontWeight: 600 }}>
                {selDest.ord} · {selDest.name}
              </span>{" "}
              — drag to assign, drag over its own cells to erase.
            </>
          )}
          <div style={{ marginTop: 4, fontSize: 11 }}>
            <strong style={{ color: selDest.color }}>{selDest.placed}</strong> / {selDest.totalScu}{" "}
            SCU placed for this stop.
          </div>
        </>
      ) : (
        <>Select a stop to load its cargo. 1 cell = 1 SCU · {CAPACITY} total.</>
      )}
      {!isShielded && !placeMsg && (
        <div style={{ marginTop: 4, fontSize: 11 }}>
          Pips on each cell read the column stack, Floor → Top.
          {layer > 0 ? " Hatched cells show cargo on the layer below." : ""}
        </div>
      )}
    </div>
  );

  // ---- route / drop-offs panel (the source-of-truth quantity view) ----
  const routePanel = (
    <section style={{ width: "100%" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          marginBottom: 10,
        }}
      >
        <h2 style={panelHeading}>Route · Drop-offs</h2>
        {destinations.length > 1 && (
          <span style={{ fontSize: 11, color: C.steel }}>Reorder = unload sequence</span>
        )}
      </div>

      {destinations.length === 0 ? (
        <div
          style={{
            border: `1px dashed ${C.panelEdge}`,
            color: C.steel,
            fontSize: 13,
            padding: "20px 14px",
            textAlign: "center",
          }}
        >
          No drop-offs yet. Add a contract below — each delivery's destination becomes a stop here.
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {destinations.map((d) => {
            const isSel = selectedDest === d.key;
            const over = d.placed > d.totalScu;
            const full = d.totalScu > 0 && d.placed === d.totalScu;
            const coms = Object.entries(d.commodities).sort((a, b) => b[1] - a[1]);
            return (
              <div
                key={d.key}
                onClick={() => selectStop(d.key)}
                style={{
                  background: C.panel,
                  borderTop: `1px solid ${isSel ? d.color : C.panelEdge}`,
                  borderRight: `1px solid ${isSel ? d.color : C.panelEdge}`,
                  borderBottom: `1px solid ${isSel ? d.color : C.panelEdge}`,
                  borderLeft: `4px solid ${d.color}`,
                  padding: "10px 12px",
                  cursor: "pointer",
                  boxShadow: isSel ? `0 0 0 1px ${d.color}` : "none",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "baseline",
                    gap: 8,
                  }}
                >
                  <span style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
                    <span style={{ ...stopChipStyle(true, d.color), width: 20, height: 20 }}>
                      {d.ord}
                    </span>
                    <span
                      style={{
                        fontFamily: "'Saira Condensed', sans-serif",
                        fontWeight: 700,
                        fontSize: 16,
                        letterSpacing: "0.04em",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {d.name}
                    </span>
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: over ? C.red : full ? d.color : C.steel,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {d.placed}/{d.totalScu} SCU{over ? " OVER" : ""}
                  </span>
                </div>

                {/* commodity breakdown — how many of each item to this stop */}
                <div style={{ marginTop: 6, display: "grid", gap: 2 }}>
                  {coms.map(([com, scu]) => (
                    <div
                      key={com}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12,
                        padding: "1px 2px",
                      }}
                    >
                      <span
                        style={{
                          ...stopChipStyle(false, d.color),
                          borderRadius: 3,
                          width: "auto",
                          minWidth: 18,
                          padding: "0 3px",
                          fontSize: 9,
                          color: d.color,
                          borderColor: `${d.color}88`,
                        }}
                      >
                        {commodityCode(com) || "?"}
                      </span>
                      <span
                        style={{
                          flex: 1,
                          color: C.bright,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {com}
                      </span>
                      <span style={{ color: C.steel, whiteSpace: "nowrap" }}>{scu} SCU</span>
                    </div>
                  ))}
                </div>

                <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      moveStop(d.key, -1);
                    }}
                    disabled={d.ord === 1}
                    style={iconBtn(d.ord === 1)}
                    title="Earlier stop"
                  >
                    ↑
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      moveStop(d.key, 1);
                    }}
                    disabled={d.ord === destinations.length}
                    style={iconBtn(d.ord === destinations.length)}
                    title="Later stop"
                  >
                    ↓
                  </button>
                  {d.placed > 0 && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        clearStopCargo(d.key);
                      }}
                      style={smallBtn(C.steel)}
                    >
                      Clear deck
                    </button>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (armed === `dlv-${d.key}`) {
                        setArmed(null);
                        deliverStop(d.key);
                      } else {
                        arm(`dlv-${d.key}`);
                      }
                    }}
                    style={{
                      ...smallBtn(d.color),
                      ...(armed === `dlv-${d.key}` ? { background: d.color, color: "#0C1117" } : {}),
                    }}
                  >
                    {armed === `dlv-${d.key}` ? "Confirm?" : "Delivered"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  // ---- contracts input panel ----
  const activeContracts = contracts.filter((c) => c.deliveries.some((d) => !d.delivered));
  const doneContracts = contracts.filter((c) => c.deliveries.every((d) => d.delivered));

  const contractsPanel = (
    <section style={{ width: "100%" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          marginBottom: 10,
        }}
      >
        <h2
          style={{ ...panelHeading, cursor: "pointer" }}
          onClick={() => setShowContracts((s) => !s)}
        >
          Contracts {showContracts ? "▾" : "▸"}
        </h2>
        <button
          onClick={() => {
            setShowContracts(true);
            setShowForm((s) => !s);
          }}
          style={{
            background: showForm ? C.panel : C.amber,
            color: showForm ? C.steel : "#0C1117",
            border: `1px solid ${showForm ? C.panelEdge : C.amber}`,
            fontFamily: "'Saira Condensed', sans-serif",
            fontWeight: 700,
            letterSpacing: "0.1em",
            fontSize: 13,
            padding: "6px 14px",
            borderRadius: 2,
            cursor: "pointer",
            textTransform: "uppercase",
          }}
        >
          {showForm ? "Cancel" : "+ Add contract"}
        </button>
      </div>

      {showContracts && showForm && (
        <div
          style={{
            background: C.panel,
            borderTop: `1px solid ${C.panelEdge}`,
            borderRight: `1px solid ${C.panelEdge}`,
            borderBottom: `1px solid ${C.panelEdge}`,
            borderLeft: `3px solid ${C.amber}`,
            padding: 12,
            marginBottom: 12,
            display: "grid",
            gap: 8,
          }}
        >
          <input
            value={form.name}
            placeholder="Contract name (optional, e.g. Covalex #2)"
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            style={inputStyle}
          />
          <div style={formGroupLabel}>
            Deliveries <span style={{ color: C.steel }}>· {formScu} SCU total</span>
          </div>
          {form.deliveries.map((d, i) => (
            <DeliveryRow
              key={i}
              d={d}
              i={i}
              onChange={(patch) => setFormDelivery(i, patch)}
              onRemove={() => removeFormDelivery(i)}
              removeDisabled={form.deliveries.length === 1}
            />
          ))}
          <button onClick={addFormDelivery} style={addRowBtn}>
            + Add delivery
          </button>
          <button
            onClick={addContract}
            disabled={!formValid}
            style={{
              background: C.amber,
              border: "none",
              color: "#0C1117",
              fontFamily: "'Saira Condensed', sans-serif",
              fontWeight: 700,
              fontSize: 14,
              letterSpacing: "0.12em",
              padding: "10px 0",
              borderRadius: 2,
              cursor: "pointer",
              textTransform: "uppercase",
              marginTop: 4,
              opacity: !formValid ? 0.4 : 1,
            }}
          >
            Log contract
          </button>
        </div>
      )}

      {showContracts && (
        <>
          {activeContracts.length === 0 && !showForm && (
            <div
              style={{
                border: `1px dashed ${C.panelEdge}`,
                color: C.steel,
                fontSize: 13,
                padding: "16px 14px",
                textAlign: "center",
              }}
            >
              No contracts logged. Add one — its deliveries feed the stops above.
            </div>
          )}

          <div style={{ display: "grid", gap: 8 }}>
            {activeContracts.map((c) => {
              const isEditing = editingId === c.id;
              const total = c.deliveries.reduce((s, d) => s + (parseInt(d.scu, 10) || 0), 0);
              const doneCount = c.deliveries.filter((d) => d.delivered).length;
              return (
                <div
                  key={c.id}
                  style={{
                    background: C.panel,
                    border: `1px solid ${C.panelEdge}`,
                    padding: "10px 12px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "baseline",
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "'Saira Condensed', sans-serif",
                        fontWeight: 700,
                        fontSize: 15,
                        letterSpacing: "0.04em",
                      }}
                    >
                      {c.name}
                    </span>
                    <span style={{ fontSize: 12, color: C.steel, whiteSpace: "nowrap" }}>
                      {total} SCU{doneCount ? ` · ${doneCount}/${c.deliveries.length} done` : ""}
                    </span>
                  </div>

                  {!isEditing && (
                    <div style={{ marginTop: 6, display: "grid", gap: 2 }}>
                      {c.deliveries.map((d, i) => {
                        const dst = destByKey[destKey(d.dest)];
                        return (
                          <div
                            key={d.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              fontSize: 12,
                              padding: "2px 2px",
                              opacity: d.delivered ? 0.5 : 1,
                            }}
                          >
                            <button
                              onClick={() => toggleDeliveryDone(c.id, i)}
                              title={d.delivered ? "Mark not delivered" : "Mark delivered"}
                              style={checkBtn(d.delivered, dst ? dst.color : C.steel)}
                            >
                              {d.delivered ? "✓" : ""}
                            </button>
                            <span
                              style={{
                                flex: 1,
                                color: C.bright,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                textDecoration: d.delivered ? "line-through" : "none",
                              }}
                            >
                              {d.commodity || "—"}
                              <span style={{ color: C.steel }}>{d.pickup ? ` @ ${d.pickup}` : ""}</span>
                            </span>
                            <span style={{ color: C.steel, whiteSpace: "nowrap" }}>{d.scu}</span>
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                color: dst ? dst.color : C.steel,
                                whiteSpace: "nowrap",
                                maxWidth: 130,
                              }}
                              title={d.dest}
                            >
                              →{" "}
                              <span
                                style={{
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {d.dest || "—"}
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {isEditing && (
                    <div
                      style={{
                        marginTop: 10,
                        display: "grid",
                        gap: 8,
                        borderTop: `1px solid ${C.panelEdge}`,
                        paddingTop: 10,
                      }}
                    >
                      <input
                        value={c.name}
                        placeholder="Contract name"
                        onChange={(e) => updateContract(c.id, { name: e.target.value })}
                        style={inputStyle}
                      />
                      <div style={formGroupLabel}>
                        Deliveries <span style={{ color: C.steel }}>· {total} SCU total</span>
                      </div>
                      {c.deliveries.map((d, i) => (
                        <DeliveryRow
                          key={d.id}
                          d={d}
                          i={i}
                          onChange={(patch) => setContractDelivery(c.id, i, patch)}
                          onRemove={() => removeContractDelivery(c.id, i)}
                          removeDisabled={c.deliveries.length === 1}
                        />
                      ))}
                      <button onClick={() => addContractDelivery(c.id)} style={addRowBtn}>
                        + Add delivery
                      </button>
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    <button
                      onClick={() => setEditingId(isEditing ? null : c.id)}
                      style={{
                        ...smallBtn(C.steel),
                        ...(isEditing ? { background: C.steel, color: "#0C1117" } : {}),
                      }}
                    >
                      {isEditing ? "Done" : "Edit"}
                    </button>
                    <button
                      onClick={() => {
                        if (armed === `rm-${c.id}`) {
                          setArmed(null);
                          removeContract(c.id);
                        } else {
                          arm(`rm-${c.id}`);
                        }
                      }}
                      style={{
                        ...smallBtn(C.red),
                        background: armed === `rm-${c.id}` ? C.red : "transparent",
                        color: armed === `rm-${c.id}` ? "#0C1117" : C.red,
                      }}
                    >
                      {armed === `rm-${c.id}` ? "Confirm?" : "Remove"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {doneContracts.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div
                style={{
                  fontSize: 11,
                  color: C.steel,
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  marginBottom: 6,
                }}
              >
                Delivered
              </div>
              {doneContracts.map((c) => (
                <div
                  key={c.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "6px 10px",
                    border: `1px solid ${C.panelEdge}`,
                    marginBottom: 6,
                    opacity: 0.55,
                    fontSize: 13,
                  }}
                >
                  <span style={{ textDecoration: "line-through" }}>
                    {c.name} · {c.deliveries.reduce((s, d) => s + d.scu, 0)} SCU
                  </span>
                  <button onClick={() => removeContract(c.id)} style={smallBtn(C.steel)}>
                    Clear
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {contracts.length > 0 && (
        <button
          onClick={resetAll}
          style={{
            ...smallBtn(C.red),
            background: armed === "reset" ? C.red : "transparent",
            color: armed === "reset" ? "#0C1117" : C.red,
            width: "100%",
            marginTop: 16,
            padding: "8px 0",
          }}
        >
          {armed === "reset" ? "Tap again to wipe everything" : "Reset manifest"}
        </button>
      )}
    </section>
  );

  const leftColumn = (
    <>
      {routePanel}
      <div style={{ height: 20 }} />
      {contractsPanel}
    </>
  );

  // ================= free-form mode UI =================

  // ---- flat top-down deck grid (one cell = a stack `height` tall) ----
  function renderFreeGrid() {
    const cols = MAIN.cols;
    const rows = MAIN.rows;
    const count = cols * rows;
    const aisle = MAIN.aisle > 0 && MAIN.aisle < cols ? MAIN.aisle : 0;
    return (
      <div
        onPointerDown={onFreePointerDown}
        onPointerMove={onFreePointerMove}
        style={{
          touchAction: ffMode === "erase" || ffSelected ? "none" : "auto",
          display: "grid",
          gridTemplateColumns: aisle
            ? `repeat(${aisle}, 1fr) 20px repeat(${cols - aisle}, 1fr)`
            : `repeat(${cols}, 1fr)`,
          gap: 3,
          background: "#080C11",
          border: `1px solid ${C.panelEdge}`,
          borderRadius: "14px 14px 2px 2px",
          padding: 6,
          cursor: ffSelected || ffMode === "erase" ? "crosshair" : "default",
          userSelect: "none",
        }}
      >
        {Array.from({ length: count }, (_, i) => {
          const o = ffCells[i];
          const dst = o ? ffDestByKey[o.dest] : null;
          const color = dst ? dst.color : null;
          const titleText = dst ? `Stop ${dst.ord} · ${dst.name} · ${o.height} high` : undefined;
          const cell = (
            <div
              key={i}
              data-ff-idx={i}
              title={titleText}
              style={{
                aspectRatio: "1",
                position: "relative",
                background: color || C.panel,
                opacity: color && ffSelected && o.dest !== ffSelected ? 0.4 : 1,
                border: color ? "1px solid rgba(0,0,0,0.4)" : "1px solid #1B232E",
                borderRadius: 2,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {o && (
                <span
                  style={{
                    fontFamily: "'IBM Plex Mono', monospace",
                    fontSize: 11,
                    fontWeight: 700,
                    color: "rgba(0,0,0,0.8)",
                    pointerEvents: "none",
                  }}
                >
                  {o.height}
                </span>
              )}
            </div>
          );
          if (aisle && i % cols === aisle - 1) {
            return (
              <Fragment key={`row-${i}`}>
                {cell}
                <div aria-hidden style={{ pointerEvents: "none" }} />
              </Fragment>
            );
          }
          return cell;
        })}
      </div>
    );
  }

  const freeDeckBody = (
    <>
      <div
        style={{
          fontSize: 11,
          color: C.steel,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          textAlign: "center",
          marginBottom: 6,
        }}
      >
        FWD — load last-stop cargo deep
      </div>
      {renderFreeGrid()}
      <div
        style={{
          height: 16,
          marginTop: 4,
          borderRadius: "0 0 4px 4px",
          background: `repeating-linear-gradient(45deg, ${C.amber} 0 10px, #14181F 10px 20px)`,
          border: `1px solid ${C.panelEdge}`,
        }}
      />
      <div
        style={{
          fontSize: 11,
          color: C.amber,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          textAlign: "center",
          marginTop: 6,
        }}
      >
        AFT RAMP — first stop unloads here
      </div>
    </>
  );

  // ---- free-form placement controls: paint/erase + brush height ----
  const renderFreeControls = (vertical) => (
    <>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: vertical ? "1fr" : "1fr 1fr",
          gap: 4,
          marginBottom: vertical ? 0 : 8,
        }}
      >
        {[
          ["paint", "PAINT"],
          ["erase", "ERASE"],
        ].map(([val, label]) => {
          const active = ffMode === val;
          const activeColor = val === "erase" ? C.red : C.bright;
          return (
            <button
              key={val}
              onClick={() => setFfMode(val)}
              style={{
                background: active ? activeColor : C.panel,
                color: active ? "#0C1117" : val === "erase" ? C.red : C.steel,
                border: `1px solid ${active ? activeColor : C.panelEdge}`,
                fontFamily: "'Saira Condensed', sans-serif",
                fontWeight: 700,
                fontSize: 12,
                letterSpacing: "0.1em",
                padding: "8px 0",
                borderRadius: 2,
                cursor: "pointer",
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div>
        <div
          style={{
            fontSize: 11,
            color: C.steel,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            marginBottom: 4,
            textAlign: vertical ? "center" : "left",
          }}
        >
          Stack Height
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${FF_MAX_H}, 1fr)`,
            gap: 4,
          }}
        >
          {Array.from({ length: FF_MAX_H }, (_, k) => k + 1).map((h) => {
            const active = ffHeight === h;
            return (
              <button
                key={h}
                onClick={() => setFfHeight(h)}
                style={{
                  background: active ? C.amber : C.panel,
                  color: active ? "#0C1117" : C.steel,
                  border: `1px solid ${active ? C.amber : C.panelEdge}`,
                  fontFamily: "'IBM Plex Mono', monospace",
                  fontWeight: 600,
                  fontSize: 13,
                  padding: "7px 0",
                  borderRadius: 2,
                  cursor: "pointer",
                }}
              >
                {h}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );

  // ---- free-form status / hint line ----
  const freeStatusLine = (
    <div
      style={{
        fontSize: 12,
        color: C.steel,
        marginTop: 12,
        lineHeight: 1.5,
        textAlign: "center",
        minHeight: 36,
      }}
    >
      {ffMode === "erase" ? (
        <>
          <span style={{ color: C.red, fontWeight: 600 }}>Erasing</span> — tap or drag over any
          painted cell to clear it.
        </>
      ) : ffSel ? (
        <>
          Painting stop{" "}
          <span style={{ color: ffSel.color, fontWeight: 600 }}>
            {ffSel.ord} · {ffSel.name}
          </span>{" "}
          at <strong>{ffHeight}</strong> high — drag to fill, drag over its own cells to clear.
          <div style={{ marginTop: 4, fontSize: 11 }}>
            <strong style={{ color: ffSel.color }}>{ffSel.placed}</strong> SCU placed for this stop.
          </div>
        </>
      ) : (
        <>Add a stop and select it, then paint the deck. Each cell = a stack {1}–{FF_MAX_H} high.</>
      )}
    </div>
  );

  // ---- free-form stops panel (replaces route + contracts) ----
  const freeStopsPanel = (
    <section style={{ width: "100%" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          marginBottom: 10,
        }}
      >
        <h2 style={panelHeading}>Stops</h2>
        {ffDestinations.length > 1 && (
          <span style={{ fontSize: 11, color: C.steel }}>Reorder = unload sequence</span>
        )}
      </div>

      <div
        style={{
          display: "flex",
          gap: 6,
          alignItems: "stretch",
          marginBottom: 12,
        }}
      >
        <div style={{ flex: "1 1 auto" }}>
          <AutocompleteInput
            value={ffStopInput}
            placeholder="Add a drop-off…"
            options={LOCATIONS}
            onChange={setFfStopInput}
          />
        </div>
        <button
          onClick={() => {
            addFreeStop(ffStopInput);
            setFfStopInput("");
          }}
          disabled={!ffStopInput.trim()}
          style={{
            background: C.amber,
            color: "#0C1117",
            border: `1px solid ${C.amber}`,
            fontFamily: "'Saira Condensed', sans-serif",
            fontWeight: 700,
            letterSpacing: "0.08em",
            fontSize: 13,
            padding: "0 14px",
            borderRadius: 2,
            cursor: "pointer",
            textTransform: "uppercase",
            opacity: ffStopInput.trim() ? 1 : 0.4,
            flex: "0 0 auto",
          }}
        >
          Add
        </button>
      </div>

      {ffDestinations.length === 0 ? (
        <div
          style={{
            border: `1px dashed ${C.panelEdge}`,
            color: C.steel,
            fontSize: 13,
            padding: "20px 14px",
            textAlign: "center",
          }}
        >
          No stops yet. Add a drop-off above, select it, then paint its cargo on the deck.
        </div>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {ffDestinations.map((d) => {
            const isSel = ffSelected === d.key;
            return (
              <div
                key={d.key}
                onClick={() => selectFreeStop(d.key)}
                style={{
                  background: C.panel,
                  borderTop: `1px solid ${isSel ? d.color : C.panelEdge}`,
                  borderRight: `1px solid ${isSel ? d.color : C.panelEdge}`,
                  borderBottom: `1px solid ${isSel ? d.color : C.panelEdge}`,
                  borderLeft: `4px solid ${d.color}`,
                  padding: "10px 12px",
                  cursor: "pointer",
                  boxShadow: isSel ? `0 0 0 1px ${d.color}` : "none",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "baseline",
                    gap: 8,
                  }}
                >
                  <span style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
                    <span style={{ ...stopChipStyle(true, d.color), width: 20, height: 20 }}>
                      {d.ord}
                    </span>
                    <span
                      style={{
                        fontFamily: "'Saira Condensed', sans-serif",
                        fontWeight: 700,
                        fontSize: 16,
                        letterSpacing: "0.04em",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {d.name}
                    </span>
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: d.placed > 0 ? d.color : C.steel,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {d.placed} SCU
                  </span>
                </div>

                <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      moveFreeStop(d.key, -1);
                    }}
                    disabled={d.ord === 1}
                    style={iconBtn(d.ord === 1)}
                    title="Earlier stop"
                  >
                    ↑
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      moveFreeStop(d.key, 1);
                    }}
                    disabled={d.ord === ffDestinations.length}
                    style={iconBtn(d.ord === ffDestinations.length)}
                    title="Later stop"
                  >
                    ↓
                  </button>
                  {d.placed > 0 && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        clearFreeStopCells(d.key);
                      }}
                      style={smallBtn(C.steel)}
                    >
                      Clear deck
                    </button>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (armed === `ff-rm-${d.key}`) {
                        setArmed(null);
                        removeFreeStop(d.key);
                      } else {
                        arm(`ff-rm-${d.key}`);
                      }
                    }}
                    style={{
                      ...smallBtn(C.red),
                      background: armed === `ff-rm-${d.key}` ? C.red : "transparent",
                      color: armed === `ff-rm-${d.key}` ? "#0C1117" : C.red,
                    }}
                  >
                    {armed === `ff-rm-${d.key}` ? "Confirm?" : "Remove"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {ffStops.length > 0 && (
        <button
          onClick={resetFree}
          style={{
            ...smallBtn(C.red),
            background: armed === "ff-reset" ? C.red : "transparent",
            color: armed === "ff-reset" ? "#0C1117" : C.red,
            width: "100%",
            marginTop: 16,
            padding: "8px 0",
          }}
        >
          {armed === "ff-reset" ? "Tap again to wipe free-form" : "Reset free-form"}
        </button>
      )}
    </section>
  );

  // ---- desktop: two-column layout ----
  if (isDesktop) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: C.hull,
          color: C.bright,
          fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
          paddingBottom: 48,
        }}
      >
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Saira+Condensed:wght@500;700&family=IBM+Plex+Mono:wght@400;600&display=swap');
          * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
          input { outline: none; }
          input:focus { border-color: ${C.amber} !important; }
          button:focus-visible { outline: 2px solid ${C.amber}; outline-offset: 2px; }
        `}</style>

        <main
          style={{
            maxWidth: 1240,
            margin: "0 auto",
            padding: "24px 24px 16px",
            display: "flex",
            gap: 28,
            alignItems: "flex-start",
          }}
        >
          {/* left column: header + load bar + (route + contracts | free-form stops) */}
          <div style={{ flex: "1 1 380px", minWidth: 320, maxWidth: 520 }}>
            <div style={{ paddingBottom: 16, marginBottom: 16, borderBottom: `1px solid ${C.panelEdge}` }}>
              {headerInner}
            </div>
            {isFree ? freeStopsPanel : leftColumn}
          </div>

          {/* right column: grid + vertical controls */}
          <div style={{ flex: "0 1 auto", display: "flex", gap: 16, alignItems: "flex-start" }}>
            <div style={{ width: gridWidth }}>
              {isFree ? freeDeckBody : deckBody}
              {isFree ? freeStatusLine : statusLine}
            </div>
            <div
              style={{
                width: 156,
                flex: "0 0 auto",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                position: "sticky",
                top: 24,
              }}
            >
              {isFree ? (
                <>
                  {renderFreeControls(true)}
                  {renderZoomControl()}
                </>
              ) : (
                <>
                  {renderModeButtons(true)}
                  {mode === "box" && renderBoxControls()}
                  {renderLayerTabs(true)}
                  {renderZoomControl()}
                </>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ---- mobile / narrow: single-column layout ----
  return (
    <div
      style={{
        minHeight: "100vh",
        background: C.hull,
        color: C.bright,
        fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
        paddingBottom: 48,
      }}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Saira+Condensed:wght@500;700&family=IBM+Plex+Mono:wght@400;600&display=swap');
        * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
        input { outline: none; }
        input:focus { border-color: ${C.amber} !important; }
        button:focus-visible { outline: 2px solid ${C.amber}; outline-offset: 2px; }
      `}</style>

      <header
        style={{
          padding: "16px 16px 12px",
          borderBottom: `1px solid ${C.panelEdge}`,
          background: `linear-gradient(180deg, #10161E 0%, ${C.hull} 100%)`,
        }}
      >
        <div style={{ maxWidth: 880, margin: "0 auto" }}>{headerInner}</div>
      </header>

      <main
        style={{
          maxWidth: 880,
          margin: "0 auto",
          padding: "16px",
          display: "flex",
          flexWrap: "wrap",
          gap: 20,
          alignItems: "flex-start",
        }}
      >
        {/* route + contracts | free-form stops */}
        <div style={{ flex: "1 1 300px", minWidth: 280 }}>{isFree ? freeStopsPanel : leftColumn}</div>

        {/* deck grid */}
        <section style={{ flex: "0 1 300px", margin: "0 auto", width: "100%", maxWidth: 320 }}>
          {isFree ? (
            <>
              <div style={{ marginBottom: 10 }}>{renderFreeControls(false)}</div>
              {freeDeckBody}
              {freeStatusLine}
            </>
          ) : (
            <>
              {renderModeButtons(false)}
              {mode === "box" && <div style={{ marginBottom: 10 }}>{renderBoxControls()}</div>}
              <div style={{ marginBottom: 10 }}>{renderLayerTabs(false)}</div>
              {deckBody}
              {statusLine}
            </>
          )}
        </section>
      </main>
    </div>
  );
}

function AutocompleteInput({ value, onChange, placeholder, options }) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const listRef = useRef(null);
  const q = (value || "").toLowerCase().trim();
  let filtered;
  if (!q) {
    filtered = options;
  } else {
    const score = (o) => {
      const lo = o.toLowerCase();
      if (lo.startsWith(q)) return 0;
      if (lo.split(/[\s-]+/).some((w) => w.startsWith(q))) return 1;
      if (lo.includes(q)) return 2;
      return 3;
    };
    filtered = options
      .map((o) => [o, score(o)])
      .filter(([, s]) => s < 3)
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .map(([o]) => o);
  }
  if (filtered.length === 1 && filtered[0].toLowerCase() === q) filtered = [];
  filtered = filtered.slice(0, 8);
  const maxIdx = filtered.length - 1;

  useEffect(() => {
    if (highlight < 0 || !listRef.current) return;
    const el = listRef.current.children[highlight];
    if (el) el.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  const choose = (opt) => {
    onChange(opt);
    setOpen(false);
    setHighlight(-1);
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setHighlight((h) => (maxIdx < 0 ? -1 : Math.min(maxIdx, h + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => (h <= 0 ? -1 : h - 1));
    } else if (e.key === "Enter") {
      if (open && highlight >= 0 && highlight <= maxIdx) {
        e.preventDefault();
        choose(filtered[highlight]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      setHighlight(-1);
    }
  };

  return (
    <div style={{ position: "relative" }}>
      <input
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setHighlight(-1);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        style={inputStyle}
      />
      {open && filtered.length > 0 && (
        <div
          ref={listRef}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            zIndex: 30,
            background: "#10161E",
            border: "1px solid #232E3C",
            borderTop: "none",
            maxHeight: 200,
            overflowY: "auto",
            boxShadow: "0 8px 16px rgba(0,0,0,0.5)",
          }}
        >
          {filtered.map((opt, idx) => (
            <div
              key={opt}
              onPointerDown={(e) => {
                e.preventDefault();
                choose(opt);
              }}
              onMouseEnter={() => setHighlight(idx)}
              style={{
                padding: "9px 10px",
                fontSize: 13,
                color: "#E8EFF6",
                cursor: "pointer",
                borderBottom: "1px solid #1B232E",
                background: idx === highlight ? "#1D2733" : "transparent",
              }}
            >
              {opt}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const inputStyle = {
  background: "#0C1117",
  border: "1px solid #232E3C",
  color: "#E8EFF6",
  fontFamily: "'IBM Plex Mono', monospace",
  fontSize: 13,
  padding: "9px 10px",
  borderRadius: 2,
  width: "100%",
};

const shipSelectStyle = {
  background: "#0C1117",
  border: `1px solid ${C.amber}`,
  color: C.bright,
  fontFamily: "'Saira Condensed', sans-serif",
  fontWeight: 700,
  fontSize: 13,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  padding: "6px 10px",
  borderRadius: 2,
  cursor: "pointer",
  flex: "1 1 auto",
  maxWidth: 320,
};

const panelHeading = {
  fontFamily: "'Saira Condensed', sans-serif",
  fontSize: 16,
  fontWeight: 700,
  letterSpacing: "0.16em",
  textTransform: "uppercase",
  margin: 0,
  color: C.steel,
};

function smallBtn(color) {
  return {
    background: "transparent",
    border: `1px solid ${color}`,
    color: color,
    fontFamily: "'Saira Condensed', sans-serif",
    fontWeight: 700,
    fontSize: 12,
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    padding: "5px 12px",
    borderRadius: 2,
    cursor: "pointer",
  };
}

function iconBtn(disabled) {
  return {
    background: "transparent",
    border: `1px solid ${disabled ? C.panelEdge : C.steel}`,
    color: disabled ? C.panelEdge : C.steel,
    fontFamily: "'IBM Plex Mono', monospace",
    fontWeight: 700,
    fontSize: 13,
    lineHeight: 1,
    width: 30,
    padding: "5px 0",
    borderRadius: 2,
    cursor: disabled ? "default" : "pointer",
  };
}

const formGroupLabel = {
  fontFamily: "'Saira Condensed', sans-serif",
  fontWeight: 700,
  fontSize: 12,
  letterSpacing: "0.14em",
  textTransform: "uppercase",
  color: C.steel,
  marginTop: 4,
};

const addRowBtn = {
  background: "transparent",
  border: `1px dashed ${C.panelEdge}`,
  color: C.steel,
  fontFamily: "'IBM Plex Mono', monospace",
  fontSize: 12,
  padding: "6px 0",
  borderRadius: 2,
  cursor: "pointer",
  width: "100%",
};

function rowDelBtn(disabled) {
  return {
    background: "transparent",
    border: `1px solid ${C.panelEdge}`,
    color: disabled ? C.panelEdge : C.steel,
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 16,
    lineHeight: 1,
    width: 30,
    height: 36,
    flex: "0 0 auto",
    borderRadius: 2,
    cursor: disabled ? "default" : "pointer",
  };
}

const stopNumStyle = {
  flex: "0 0 auto",
  width: 22,
  height: 22,
  borderRadius: "50%",
  border: `1px solid ${C.panelEdge}`,
  color: C.steel,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: 12,
  fontWeight: 700,
};

function checkBtn(checked, color) {
  return {
    flex: "0 0 auto",
    width: 18,
    height: 18,
    borderRadius: 3,
    border: `1px solid ${checked ? color : C.steel}`,
    background: checked ? color : "transparent",
    color: checked ? "#0C1117" : C.steel,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 12,
    fontWeight: 700,
    lineHeight: 1,
    cursor: "pointer",
    padding: 0,
  };
}

function stopChipStyle(active, color) {
  return {
    flex: "0 0 auto",
    width: 18,
    height: 18,
    borderRadius: "50%",
    border: `1px solid ${active ? color : C.panelEdge}`,
    background: active ? color : "transparent",
    color: active ? "#0C1117" : C.steel,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: 11,
    fontWeight: 700,
  };
}
