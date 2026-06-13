import { useState, useEffect, useRef, useMemo, useCallback } from "react";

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

const MISSION_COLORS = [
  "#4FC3F7", "#E57BD8", "#7ED491", "#F2A33C",
  "#EF6A5A", "#9D8CFF", "#E8D44D", "#4ED8C3",
];

const STORAGE_KEY = "taurus-manifest-v5"; // { activeShip, ships: { [id]: {missions, cells, boxes} } }
const STORAGE_KEY_V4 = "taurus-manifest-v4"; // legacy single-ship (Taurus); migrated on first load
const STORAGE_KEY_V3 = "taurus-manifest-v3"; // older single-ship; migrated on first load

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
// Base width chosen so 100% zoom matches the old 75% view.
const GRID_BASE_WIDTH = 225;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.25;

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

// ---- contract helpers ----
// Total SCU to load for a contract = sum of its pickup amounts.
function missionScu(m) {
  return (m.pickups || []).reduce((s, p) => s + (parseInt(p.scu, 10) || 0), 0);
}
// 1-based stop number for a destination id within a contract (null if unknown).
function destOrdinal(m, destId) {
  if (!m || !destId) return null;
  const i = (m.destinations || []).findIndex((d) => d.id === destId);
  return i < 0 ? null : i + 1;
}
// commodity name for a pickup id within a contract (null if unknown).
function commodityFor(m, pickupId) {
  if (!m || !pickupId) return null;
  const p = (m.pickups || []).find((x) => x.id === pickupId);
  return p ? p.commodity || null : null;
}
// short uppercase code for a commodity name, e.g. "Medical Supplies" -> "MED".
function commodityCode(name) {
  if (!name) return null;
  return name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || null;
}
// small rounded tag drawn on placed cargo when showing commodities.
function commodityBadge(code) {
  return (
    <span
      style={{
        fontSize: 8,
        fontWeight: 700,
        letterSpacing: "0.02em",
        color: "rgba(0,0,0,0.85)",
        background: "rgba(255,255,255,0.55)",
        border: "1px solid rgba(0,0,0,0.6)",
        borderRadius: 3,
        padding: "1px 2px",
        lineHeight: 1,
        pointerEvents: "none",
      }}
    >
      {code}
    </span>
  );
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

// Normalize any persisted mission (incl. legacy v3) into the v4 shape.
function normalizeMission(m) {
  const pickups =
    m.pickups && m.pickups.length
      ? m.pickups.map((p) => ({
          id: p.id || uid(),
          location: p.location || "",
          commodity: p.commodity || m.commodity || "",
          scu: parseInt(p.scu, 10) || 0,
        }))
      : [{ id: uid(), location: "", commodity: m.commodity || "", scu: parseInt(m.scu, 10) || 0 }];
  let destinations;
  if (m.destinations && m.destinations.length) {
    destinations = m.destinations.map((d) =>
      typeof d === "string"
        ? { id: uid(), location: d, delivered: false }
        : { id: d.id || uid(), location: d.location || "", delivered: !!d.delivered }
    );
  } else if (m.dest) {
    destinations = [{ id: uid(), location: m.dest }];
  } else {
    destinations = [];
  }
  return {
    id: m.id || uid(),
    name: m.name || "",
    color: m.color,
    delivered: !!m.delivered,
    pickups,
    destinations,
  };
}

// Normalize one saved ship blob ({missions, cells, boxes}) into in-memory shape.
function hydrate(data) {
  const missions = (data.missions || []).map(normalizeMission);
  // cell values: legacy string missionId -> { m, d: null, p: null }
  const cells = {};
  for (const [k, v] of Object.entries(data.cells || {})) {
    cells[k] = typeof v === "string" ? { m: v, d: null, p: null } : { p: null, ...v };
  }
  const boxes = (data.boxes || []).map((b) => ({ destId: null, pickupId: null, ...b }));
  return { missions, cells, boxes };
}

// A single editable pickup: location, commodity, and SCU. Used by both the
// add-contract form and the inline editor.
function PickupRow({ p, i, onChange, onRemove, removeDisabled }) {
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
            value={p.location}
            placeholder="Pickup location"
            options={LOCATIONS}
            onChange={(v) => onChange({ location: v })}
          />
        </div>
        <button
          onClick={onRemove}
          disabled={removeDisabled}
          style={rowDelBtn(removeDisabled)}
          title="Remove pickup"
        >
          ×
        </button>
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <div style={{ flex: "1 1 auto" }}>
          <AutocompleteInput
            value={p.commodity}
            placeholder="Commodity"
            options={COMMODITIES}
            onChange={(v) => onChange({ commodity: v })}
          />
        </div>
        <input
          value={p.scu || ""}
          placeholder="SCU"
          inputMode="numeric"
          onChange={(e) => onChange({ scu: e.target.value.replace(/\D/g, "") })}
          style={{ ...inputStyle, width: 64, flex: "0 0 auto" }}
        />
      </div>
    </div>
  );
}

export default function TaurusManifest() {
  const [shipId, setShipId] = useState(DEFAULT_SHIP);
  const [missions, setMissions] = useState([]);
  const [cells, setCells] = useState({}); // freehand: { cellIndex: missionId }
  const [boxes, setBoxes] = useState([]); // stamped: {id, missionId, size, rot, grid, layer, row, col}
  // saved manifests for the ships that aren't the active one (active lives in the
  // missions/cells/boxes state above so existing setters stay untouched).
  const shipStore = useRef({});
  const [selectedId, setSelectedId] = useState(null);
  const [destId, setDestId] = useState(null); // active destination (stop) for new placements
  const [pickupId, setPickupId] = useState(null); // active pickup (commodity) for new placements
  const [labelMode, setLabelMode] = useState("stop"); // grid badge: "stop" | "commodity"
  const [editingId, setEditingId] = useState(null); // contract being inline-edited
  const [layer, setLayer] = useState(0); // 0..2 main, 3 = shielded
  const [mode, setMode] = useState("paint"); // "paint" | "box"
  const [boxSize, setBoxSize] = useState(4);
  const [boxRot, setBoxRot] = useState(false);
  const [hoverIdx, setHoverIdx] = useState(null); // cell under pointer (box-stamp preview)
  const [placeMsg, setPlaceMsg] = useState(null);
  const [form, setForm] = useState({
    name: "",
    pickups: [{ location: "", commodity: "", scu: "" }],
    destinations: [{ location: "" }],
  });
  const [showForm, setShowForm] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia("(min-width: 900px)").matches
  );

  // ---- active-ship geometry ----
  // Destructured to the same names the rest of the component already uses, so
  // geometry becomes ship-driven without touching every call site.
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
  const [armed, setArmed] = useState(null); // "reset" | "rm-<missionId>"
  const armTimer = useRef(null);

  function arm(key) {
    setArmed(key);
    if (armTimer.current) clearTimeout(armTimer.current);
    armTimer.current = setTimeout(() => setArmed(null), 3000);
  }

  // load the active ship's manifest into the working state
  function applyShipData(id, d) {
    setShipId(id);
    setMissions(d.missions);
    setCells(d.cells);
    setBoxes(d.boxes);
  }

  // ---- load / save ----
  useEffect(() => {
    const empty = () => ({ missions: [], cells: {}, boxes: [] });
    (async () => {
      try {
        const result = await window.storage.get(STORAGE_KEY); // v5: per-ship
        if (result && result.value) {
          const data = JSON.parse(result.value);
          const saved = data.ships || {};
          const store = {};
          for (const id of SHIP_IDS) store[id] = saved[id] ? hydrate(saved[id]) : empty();
          shipStore.current = store;
          const active = SHIPS[data.activeShip] ? data.activeShip : DEFAULT_SHIP;
          applyShipData(active, store[active]);
          setLoaded(true);
          return;
        }
        // migrate a legacy single-ship manifest (v4, then v3) into the Taurus slot
        let legacy = await window.storage.get(STORAGE_KEY_V4);
        if (!legacy || !legacy.value) legacy = await window.storage.get(STORAGE_KEY_V3);
        if (legacy && legacy.value) {
          const taurus = hydrate(JSON.parse(legacy.value));
          const store = {};
          for (const id of SHIP_IDS) store[id] = id === "taurus" ? taurus : empty();
          shipStore.current = store;
          applyShipData("taurus", taurus);
          flash("Imported your previous manifest.");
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
        const ships = { ...shipStore.current, [shipId]: { missions, cells, boxes } };
        await window.storage.set(STORAGE_KEY, JSON.stringify({ activeShip: shipId, ships }));
      } catch (e) {
        console.error("Save failed", e);
      }
    }, 500);
    return () => clearTimeout(saveTimer.current);
  }, [missions, cells, boxes, shipId, loaded]);

  // switch the active ship: stash the current manifest, load the target's.
  function switchShip(nextId) {
    if (nextId === shipId || !SHIPS[nextId]) return;
    shipStore.current = { ...shipStore.current, [shipId]: { missions, cells, boxes } };
    const next = shipStore.current[nextId] || { missions: [], cells: {}, boxes: [] };
    setMissions(next.missions);
    setCells(next.cells);
    setBoxes(next.boxes);
    setShipId(nextId);
    // reset placement-related UI so nothing points at the old ship's data
    setSelectedId(null);
    setDestId(null);
    setPickupId(null);
    setEditingId(null);
    setLayer(0);
    setMode("paint");
    setHoverIdx(null);
    setArmed(null);
    setShowForm(false);
  }

  function flash(msg) {
    setPlaceMsg(msg);
    if (msgTimer.current) clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => setPlaceMsg(null), 1800);
  }

  // ---- combined occupancy: cellIdx -> {missionId, boxId, size, anchorOnLayer} ----
  const occ = useMemo(() => {
    const map = {};
    for (const [k, v] of Object.entries(cells)) {
      map[k] = { missionId: v.m, destId: v.d ?? null, pickupId: v.p ?? null, boxId: null };
    }
    for (const b of boxes) {
      const idxs = boxCellIndices(b);
      if (!idxs) continue;
      // anchor cell per layer = min idx on that layer for the label
      const perLayerMin = {};
      for (const i of idxs) {
        const d = decodeIdx(i);
        if (perLayerMin[d.layer] === undefined || i < perLayerMin[d.layer])
          perLayerMin[d.layer] = i;
      }
      const anchors = new Set(Object.values(perLayerMin));
      for (const i of idxs) {
        map[i] = {
          missionId: b.missionId,
          destId: b.destId ?? null,
          pickupId: b.pickupId ?? null,
          boxId: b.id,
          size: b.size,
          anchor: anchors.has(i),
        };
      }
    }
    return map;
  }, [cells, boxes, geo]);

  const totalAllocated = Object.keys(occ).length;
  const missionById = Object.fromEntries(missions.map((m) => [m.id, m]));
  const selected = selectedId ? missionById[selectedId] : null;

  const allocFor = useCallback(
    (id) => Object.values(occ).filter((o) => o.missionId === id).length,
    [occ]
  );

  // ---- mission actions ----
  const formScu = form.pickups.reduce((s, p) => s + (parseInt(p.scu, 10) || 0), 0);
  const formValid = !!form.name.trim() && formScu > 0;

  function addMission() {
    if (!formValid) return;
    const used = new Set(missions.map((m) => m.color));
    const color =
      MISSION_COLORS.find((c) => !used.has(c)) ||
      MISSION_COLORS[missions.length % MISSION_COLORS.length];
    const pickups = form.pickups
      .filter((p) => p.location.trim() || p.commodity.trim() || parseInt(p.scu, 10))
      .map((p) => ({
        id: uid(),
        location: p.location.trim(),
        commodity: p.commodity.trim(),
        scu: parseInt(p.scu, 10) || 0,
      }));
    const destinations = form.destinations
      .filter((d) => d.location.trim())
      .map((d) => ({ id: uid(), location: d.location.trim() }));
    const m = {
      id: uid(),
      name: form.name.trim(),
      color,
      delivered: false,
      pickups: pickups.length ? pickups : [{ id: uid(), location: "", commodity: "", scu: formScu }],
      destinations,
    };
    setMissions((prev) => [...prev, m]);
    setSelectedId(m.id);
    setDestId(destinations[0]?.id ?? null);
    setPickupId(m.pickups[0]?.id ?? null);
    setForm({
      name: "",
      pickups: [{ location: "", commodity: "", scu: "" }],
      destinations: [{ location: "" }],
    });
    setShowForm(false);
  }

  function clearMissionCargo(id) {
    setCells((prev) => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) if (v.m !== id) next[k] = v;
      return next;
    });
    setBoxes((prev) => prev.filter((b) => b.missionId !== id));
  }

  // pick a contract and default its active stop to the first destination
  function selectMission(id) {
    setEditingId(null);
    if (selectedId === id) {
      setSelectedId(null);
      setDestId(null);
      setPickupId(null);
      return;
    }
    setSelectedId(id);
    const dests = missionById[id]?.destinations || [];
    setDestId((dests.find((d) => !d.delivered) || dests[0])?.id ?? null);
    setPickupId(missionById[id]?.pickups?.[0]?.id ?? null);
  }

  // ---- inline editing of an existing contract (live) ----
  const updateMission = (id, patch) =>
    setMissions((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  const setMissionPickup = (id, i, patch) =>
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, pickups: m.pickups.map((p, j) => (j === i ? { ...p, ...patch } : p)) } : m
      )
    );
  const addMissionPickup = (id) =>
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id
          ? { ...m, pickups: [...m.pickups, { id: uid(), location: "", commodity: "", scu: 0 }] }
          : m
      )
    );
  // removing a pickup also clears any cargo tagged to it
  const removeMissionPickup = (id, i) => {
    const mm = missionById[id];
    if (!mm || mm.pickups.length <= 1) return;
    const removedId = mm.pickups[i]?.id;
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, pickups: m.pickups.filter((_, j) => j !== i) } : m
      )
    );
    if (removedId) {
      setCells((prev) => {
        const next = {};
        for (const [k, v] of Object.entries(prev))
          next[k] = v.p === removedId ? { ...v, p: null } : v;
        return next;
      });
      setBoxes((prev) => prev.map((b) => (b.pickupId === removedId ? { ...b, pickupId: null } : b)));
      if (pickupId === removedId) setPickupId(null);
    }
  };
  const setMissionDest = (id, i, patch) =>
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id
          ? { ...m, destinations: m.destinations.map((d, j) => (j === i ? { ...d, ...patch } : d)) }
          : m
      )
    );
  const addMissionDest = (id) =>
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, destinations: [...m.destinations, { id: uid(), location: "" }] } : m
      )
    );
  // removing a stop also clears any cargo tagged to it
  const removeMissionDest = (id, i) => {
    const mm = missionById[id];
    if (!mm || mm.destinations.length <= 1) return;
    const removedId = mm.destinations[i]?.id;
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, destinations: m.destinations.filter((_, j) => j !== i) } : m
      )
    );
    if (removedId) {
      setCells((prev) => {
        const next = {};
        for (const [k, v] of Object.entries(prev))
          next[k] = v.d === removedId ? { ...v, d: null } : v;
        return next;
      });
      setBoxes((prev) => prev.map((b) => (b.destId === removedId ? { ...b, destId: null } : b)));
      if (destId === removedId) setDestId(null);
    }
  };

  // ---- contract-form row editing ----
  const setPickup = (i, patch) =>
    setForm((f) => ({ ...f, pickups: f.pickups.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  const addPickup = () =>
    setForm((f) => ({ ...f, pickups: [...f.pickups, { location: "", commodity: "", scu: "" }] }));
  const removePickup = (i) =>
    setForm((f) => ({
      ...f,
      pickups: f.pickups.length > 1 ? f.pickups.filter((_, j) => j !== i) : f.pickups,
    }));
  const setDest = (i, patch) =>
    setForm((f) => ({
      ...f,
      destinations: f.destinations.map((d, j) => (j === i ? { ...d, ...patch } : d)),
    }));
  const addDest = () =>
    setForm((f) => ({ ...f, destinations: [...f.destinations, { location: "" }] }));
  const removeDest = (i) =>
    setForm((f) => ({
      ...f,
      destinations:
        f.destinations.length > 1 ? f.destinations.filter((_, j) => j !== i) : f.destinations,
    }));

  function markDelivered(id) {
    clearMissionCargo(id);
    setMissions((prev) => prev.map((m) => (m.id === id ? { ...m, delivered: true } : m)));
    if (editingId === id) setEditingId(null);
    if (selectedId === id) setSelectedId(null);
  }

  // check off a single stop: mark it delivered and clear the cargo tagged to it
  function toggleDestDelivered(id, dId) {
    const mm = missionById[id];
    const dest = mm?.destinations.find((d) => d.id === dId);
    const nowDelivered = !dest?.delivered;
    setMissions((prev) =>
      prev.map((m) =>
        m.id === id
          ? {
              ...m,
              destinations: m.destinations.map((d) =>
                d.id === dId ? { ...d, delivered: nowDelivered } : d
              ),
            }
          : m
      )
    );
    if (nowDelivered) {
      setCells((prev) => {
        const next = {};
        for (const [k, v] of Object.entries(prev))
          if (!(v.m === id && v.d === dId)) next[k] = v;
        return next;
      });
      setBoxes((prev) => prev.filter((b) => !(b.missionId === id && b.destId === dId)));
    }
  }

  function removeMission(id) {
    clearMissionCargo(id);
    setMissions((prev) => prev.filter((m) => m.id !== id));
    if (editingId === id) setEditingId(null);
    if (selectedId === id) setSelectedId(null);
  }

  function resetAll() {
    if (armed !== "reset") {
      arm("reset");
      return;
    }
    setArmed(null);
    setMissions([]);
    setCells({});
    setBoxes([]);
    setSelectedId(null);
  }

  // ---- placement ----
  function removeBox(boxId) {
    setBoxes((prev) => prev.filter((b) => b.id !== boxId));
  }

  function paintCell(idx) {
    if (!selectedId) return;
    const o = occ[idx];
    if (dragRef.current.erase) {
      if (o && o.missionId === selectedId) {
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
      setCells((prev) => ({ ...prev, [idx]: { m: selectedId, d: destId, p: pickupId } }));
    }
  }

  function stampBox(idx) {
    if (!selectedId) return;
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

    // clamp anchor so footprint stays in bounds (forgiving taps near edges)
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
      missionId: selectedId,
      destId,
      pickupId,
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
    // the box's bottom layer must be fully supported (floor or cargo beneath)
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
    if (mode !== "erase" && !selectedId) return;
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
    dragRef.current.erase = !!(o && o.missionId === selectedId);
    paintCell(idx);
  }

  function onGridPointerMove(e) {
    const idx = cellFromPoint(e.clientX, e.clientY);
    if (mode === "box") {
      setHoverIdx(idx); // drives the placement-footprint ghost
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

  const activeMissions = missions.filter((m) => !m.delivered);
  const deliveredMissions = missions.filter((m) => m.delivered);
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
  // Returns { map: {cellIdx: {top,right,bottom,left}}, valid } or null.
  const preview = useMemo(() => {
    if (mode !== "box" || !selectedId || hoverIdx == null) return null;
    const d = decodeIdx(hoverIdx);
    // only preview on the hold/layer currently shown
    if (isShielded ? d.grid !== "shield" : d.grid !== "main" || d.layer !== layer)
      return null;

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

    // collision check across all layers the box would occupy
    const box = {
      size: boxSize,
      rot: boxRot,
      grid: d.grid,
      layer: isShield ? 0 : d.layer,
      row,
      col,
    };
    const idxs = boxCellIndices(box);
    if (!idxs) valid = false;
    else if (idxs.some((i) => occ[i])) valid = false;
    // bottom layer must be supported from below
    else if (
      !isShield &&
      d.layer > 0 &&
      !idxs.filter((i) => decodeIdx(i).layer === d.layer).every((i) => cellSupported(i, occ))
    )
      valid = false;

    // footprint cells on the displayed layer only, with edge flags
    const map = {};
    for (let r = 0; r < len; r++) {
      for (let c = 0; c < wid; c++) {
        const idx = isShield
          ? shieldIdx(row + r, col + c)
          : mainIdx(d.layer, row + r, col + c);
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
  }, [mode, selectedId, hoverIdx, boxSize, boxRot, layer, isShielded, occ, geo]);

  // ---- render one grid ----
  function renderGrid(cols, rows, baseOf, belowBaseOf) {
    const count = cols * rows;
    return (
      <div
        onPointerDown={onGridPointerDown}
        onPointerMove={onGridPointerMove}
        onPointerLeave={() => setHoverIdx(null)}
        style={{
          touchAction:
            (mode === "paint" && selectedId) || mode === "erase" ? "none" : "auto",
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, 1fr)`,
          gap: 3,
          background: "#080C11",
          border: `1px solid ${C.panelEdge}`,
          borderRadius: isShielded ? 6 : "14px 14px 2px 2px",
          padding: 6,
          cursor: selectedId || mode === "erase" ? "crosshair" : "default",
          userSelect: "none",
        }}
      >
        {Array.from({ length: count }, (_, i) => {
          const idx = baseOf + i;
          const o = occ[idx];
          const m = o ? missionById[o.missionId] : null;
          const dnum = m ? destOrdinal(m, o.destId) : null;
          const commodity = m ? commodityFor(m, o.pickupId) : null;
          // on-cell badge follows the label toggle (stop number vs commodity code)
          const badge =
            labelMode === "commodity"
              ? (commodity && commodityBadge(commodityCode(commodity)))
              : dnum != null && destBadge(dnum);
          const titleText = m
            ? `${m.name}${commodity ? ` · ${commodity}` : ""}${dnum != null ? ` → stop ${dnum}` : ""}`
            : undefined;
          const pv = preview && preview.map[idx];
          const pvColor = preview && (preview.valid ? C.amber : C.red);
          let ghost = null;
          if (!m && belowBaseOf !== null) {
            const below = occ[belowBaseOf + i];
            if (below && missionById[below.missionId]) ghost = missionById[below.missionId].color;
          }
          // column stack (floor -> top) for main grid cells
          const isMainGrid = baseOf < SHIELD_BASE;
          let stack = null;
          if (isMainGrid) {
            const row = Math.floor(i / cols);
            const col = i % cols;
            stack = Array.from({ length: deckLayers }, (_, l) => {
              const so = occ[mainIdx(l, row, col)];
              return so && missionById[so.missionId] ? missionById[so.missionId].color : null;
            });
            if (!stack.some(Boolean)) stack = null;
          }
          return (
            <div
              key={idx}
              data-idx={idx}
              title={titleText}
              style={{
                aspectRatio: "1",
                position: "relative",
                background: m
                  ? m.color
                  : ghost
                  ? `repeating-linear-gradient(45deg, ${ghost}33 0 4px, transparent 4px 8px)`
                  : C.panel,
                opacity: m && selectedId && o.missionId !== selectedId ? 0.45 : 1,
                border: m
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
                ? badge || (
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
              {o && !o.boxId && badge}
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
                    <span style={{ fontSize: 10, fontWeight: 700, color: pvColor }}>
                      {boxSize}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // ---- header (ship picker + title + subtitle + ship load bar) ----
  const ship = geo.ship;
  const tagline = hasShield
    ? `Cargo Manifest · Main ${MAIN.rows}×${MAIN.cols}×${MAIN.layers} · Shielded ${SHIELD_TOTAL} SCU`
    : `Cargo Manifest · Hold ${MAIN.cols}×${MAIN.rows}×${MAIN.layers} · ${CAPACITY} SCU`;
  const headerInner = (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 10,
        }}
      >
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
        <select
          value={shipId}
          onChange={(e) => switchShip(e.target.value)}
          style={shipSelectStyle}
        >
          {SHIP_IDS.map((id) => (
            <option key={id} value={id}>
              {SHIPS[id].name}
            </option>
          ))}
        </select>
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
          <span style={{ color: totalAllocated > CAPACITY ? C.red : C.bright }}>
            {totalAllocated} / {CAPACITY} SCU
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
          {activeMissions.map((m) => {
            const a = allocFor(m.id);
            if (!a) return null;
            return (
              <div
                key={m.id}
                style={{
                  width: `${(a / CAPACITY) * 100}%`,
                  background: m.color,
                  transition: "width 0.2s",
                }}
              />
            );
          })}
        </div>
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
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(7, 1fr)",
          gap: 4,
          marginBottom: 6,
        }}
      >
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
  // deck layers (floor → top) followed by the shielded hold tab, if the ship has one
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
            <div
              style={{
                fontFamily: "'IBM Plex Mono', monospace",
                fontSize: 10,
                fontWeight: 400,
              }}
            >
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
            onClick={() =>
              setZoom((z) => Math.max(ZOOM_MIN, +(z - ZOOM_STEP).toFixed(2)))
            }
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
            onClick={() =>
              setZoom((z) => Math.min(ZOOM_MAX, +(z + ZOOM_STEP).toFixed(2)))
            }
            disabled={zoom >= ZOOM_MAX}
            style={zb(zoom >= ZOOM_MAX)}
          >
            +
          </button>
        </div>
      </div>
    );
  };

  // ---- grid badge toggle: stop number vs commodity code ----
  const renderLabelToggle = () => (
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
        Cell label
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
        {[
          ["stop", "STOP #"],
          ["commodity", "ITEM"],
        ].map(([val, lbl]) => {
          const active = labelMode === val;
          return (
            <button
              key={val}
              onClick={() => setLabelMode(val)}
              style={{
                background: active ? C.amber : C.panel,
                color: active ? "#0C1117" : C.steel,
                border: `1px solid ${active ? C.amber : C.panelEdge}`,
                fontFamily: "'Saira Condensed', sans-serif",
                fontWeight: 700,
                fontSize: 11,
                letterSpacing: "0.08em",
                padding: "7px 0",
                borderRadius: 2,
                cursor: "pointer",
              }}
            >
              {lbl}
            </button>
          );
        })}
      </div>
    </div>
  );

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
        Shielded hold — scan-resistant · 6 SCU
      </div>
      <div style={{ maxWidth: 140 * (isDesktop ? zoom : 1), margin: "0 auto" }}>
        {renderGrid(SHIELD.cols, SHIELD.rows, SHIELD_BASE, null)}
      </div>
    </>
  );

  // ---- status / hint line under the grid ----
  const activeStop = selected ? destOrdinal(selected, destId) : null;
  const activeLoc =
    selected && destId
      ? selected.destinations.find((d) => d.id === destId)?.location || null
      : null;
  const activeCommodity = selected ? commodityFor(selected, pickupId) : null;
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
      ) : selected ? (
        <>
          {mode === "box" ? (
            <>
              Stamping {boxSize} SCU boxes for{" "}
              <span style={{ color: selected.color, fontWeight: 600 }}>{selected.name}</span> — tap
              empty cells to place. Tall boxes auto-fill the layers above.
            </>
          ) : (
            <>
              Painting{" "}
              <span style={{ color: selected.color, fontWeight: 600 }}>{selected.name}</span> — drag
              to assign, drag over its own cells to erase.
            </>
          )}
          {(activeStop != null || activeCommodity) && (
            <div style={{ marginTop: 4, fontSize: 11 }}>
              Tagging
              {activeCommodity ? (
                <>
                  {" "}
                  <strong style={{ color: selected.color }}>{activeCommodity}</strong>
                </>
              ) : (
                " cargo"
              )}
              {activeStop != null && (
                <>
                  {" → "}
                  <strong style={{ color: selected.color }}>stop {activeStop}</strong>
                  {activeLoc ? ` · ${activeLoc}` : ""}
                </>
              )}
              .
            </div>
          )}
        </>
      ) : (
        <>Select a contract to place its cargo. 1 cell = 1 SCU · {CAPACITY} total.</>
      )}
      {!isShielded && !placeMsg && (
        <div style={{ marginTop: 4, fontSize: 11 }}>
          Pips on each cell read the column stack, Floor → Top.
          {layer > 0 ? " Hatched cells show cargo on the layer below." : ""}
        </div>
      )}
    </div>
  );

  // ---- contracts panel (logging + list) ----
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
          style={{
            fontFamily: "'Saira Condensed', sans-serif",
            fontSize: 16,
            fontWeight: 700,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            margin: 0,
            color: C.steel,
          }}
        >
          Contracts
        </h2>
        <button
          onClick={() => setShowForm((s) => !s)}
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

      {showForm && (
        <div
          style={{
            background: C.panel,
            border: `1px solid ${C.panelEdge}`,
            borderLeft: `3px solid ${C.amber}`,
            padding: 12,
            marginBottom: 12,
            display: "grid",
            gap: 8,
          }}
        >
          <input
            value={form.name}
            placeholder="Contract name (e.g. Covalex #2)"
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            style={inputStyle}
          />

          {/* pickups — each can be a different commodity */}
          <div style={formGroupLabel}>
            Pickups <span style={{ color: C.steel }}>· {formScu} SCU total</span>
          </div>
          {form.pickups.map((p, i) => (
            <PickupRow
              key={i}
              p={p}
              i={i}
              onChange={(patch) => setPickup(i, patch)}
              onRemove={() => removePickup(i)}
              removeDisabled={form.pickups.length === 1}
            />
          ))}
          <button onClick={addPickup} style={addRowBtn}>
            + Add pickup
          </button>

          {/* destinations (numbered stops) */}
          <div style={formGroupLabel}>Destinations</div>
          {form.destinations.map((d, i) => (
            <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span style={stopNumStyle}>{i + 1}</span>
              <div style={{ flex: "1 1 auto" }}>
                <AutocompleteInput
                  value={d.location}
                  placeholder={`Stop ${i + 1} (e.g. Everus Harbor)`}
                  options={LOCATIONS}
                  onChange={(v) => setDest(i, { location: v })}
                />
              </div>
              <button
                onClick={() => removeDest(i)}
                disabled={form.destinations.length === 1}
                style={rowDelBtn(form.destinations.length === 1)}
                title="Remove destination"
              >
                ×
              </button>
            </div>
          ))}
          <button onClick={addDest} style={addRowBtn}>
            + Add destination
          </button>

          <button
            onClick={addMission}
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

      {activeMissions.length === 0 && !showForm && (
        <div
          style={{
            border: `1px dashed ${C.panelEdge}`,
            color: C.steel,
            fontSize: 13,
            padding: "20px 14px",
            textAlign: "center",
          }}
        >
          No contracts logged. Add one, then place its cargo on the deck.
        </div>
      )}

      <div style={{ display: "grid", gap: 8 }}>
        {activeMissions.map((m) => {
          const alloc = allocFor(m.id);
          const target = missionScu(m);
          const isSel = selectedId === m.id;
          const isEditing = editingId === m.id;
          const over = alloc > target;
          const full = target > 0 && alloc === target;
          // SCU placed per destination (stop) and per pickup (commodity)
          const destAlloc = {};
          const pickupAlloc = {};
          for (const o of Object.values(occ))
            if (o.missionId === m.id) {
              if (o.destId) destAlloc[o.destId] = (destAlloc[o.destId] || 0) + 1;
              if (o.pickupId) pickupAlloc[o.pickupId] = (pickupAlloc[o.pickupId] || 0) + 1;
            }
          const tagged = Object.values(destAlloc).reduce((a, b) => a + b, 0);
          const untagged = alloc - tagged;
          return (
            <div
              key={m.id}
              onClick={() => selectMission(m.id)}
              style={{
                background: C.panel,
                border: `1px solid ${isSel ? m.color : C.panelEdge}`,
                borderLeft: `4px solid ${m.color}`,
                padding: "10px 12px",
                cursor: "pointer",
                boxShadow: isSel ? `0 0 0 1px ${m.color}` : "none",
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
                    fontSize: 16,
                    letterSpacing: "0.04em",
                  }}
                >
                  {m.name}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: over ? C.red : full ? m.color : C.steel,
                    whiteSpace: "nowrap",
                  }}
                >
                  {alloc}/{target} SCU{over ? " OVER" : ""}
                </span>
              </div>

              {!isEditing && m.pickups && m.pickups.length > 0 && (
                <div style={{ marginTop: 4, display: "grid", gap: 2 }}>
                  {m.pickups.map((p, i) => {
                    const active = isSel && pickupId === p.id;
                    const placed = pickupAlloc[p.id] || 0;
                    return (
                      <div
                        key={p.id || i}
                        onClick={
                          isSel
                            ? (e) => {
                                e.stopPropagation();
                                setPickupId(p.id);
                              }
                            : undefined
                        }
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12,
                          padding: "2px 4px",
                          borderRadius: 2,
                          cursor: isSel ? "pointer" : "inherit",
                          background: active ? `${m.color}22` : "transparent",
                        }}
                      >
                        <span
                          style={{
                            ...stopChipStyle(active, m.color),
                            borderRadius: 3,
                            width: "auto",
                            minWidth: 18,
                            padding: "0 3px",
                            fontSize: 9,
                          }}
                        >
                          {commodityCode(p.commodity) || "↑"}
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
                          {p.commodity || "—"}
                          <span style={{ color: C.steel }}>
                            {p.location ? ` @ ${p.location}` : ""}
                          </span>
                        </span>
                        <span style={{ color: C.steel, whiteSpace: "nowrap" }}>
                          {placed}/{p.scu || 0}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {!isEditing && m.destinations && m.destinations.length > 0 && (
                <div style={{ marginTop: 6, display: "grid", gap: 2 }}>
                  {m.destinations.map((d, i) => {
                    const active = isSel && destId === d.id;
                    const done = !!d.delivered;
                    return (
                      <div
                        key={d.id}
                        onClick={
                          isSel && !done
                            ? (e) => {
                                e.stopPropagation();
                                setDestId(d.id);
                              }
                            : undefined
                        }
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12,
                          padding: "2px 4px",
                          borderRadius: 2,
                          cursor: isSel && !done ? "pointer" : "inherit",
                          background: active ? `${m.color}22` : "transparent",
                          opacity: done ? 0.5 : 1,
                        }}
                      >
                        <span style={stopChipStyle(active, m.color)}>{i + 1}</span>
                        <span
                          style={{
                            flex: 1,
                            color: C.bright,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            textDecoration: done ? "line-through" : "none",
                          }}
                        >
                          {d.location || "—"}
                        </span>
                        <span style={{ color: C.steel, whiteSpace: "nowrap" }}>
                          {done ? "delivered" : `${destAlloc[d.id] || 0} SCU`}
                        </span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleDestDelivered(m.id, d.id);
                          }}
                          title={done ? "Mark stop not delivered" : "Check off this stop"}
                          style={checkBtn(done, m.color)}
                        >
                          {done ? "✓" : ""}
                        </button>
                      </div>
                    );
                  })}
                  {untagged > 0 && (
                    <div style={{ fontSize: 11, color: C.steel, opacity: 0.7, paddingLeft: 4 }}>
                      Unassigned: {untagged} SCU
                    </div>
                  )}
                </div>
              )}

              {!isEditing && isSel && (
                <div style={{ fontSize: 11, color: C.steel, opacity: 0.7, marginTop: 6 }}>
                  Tap a pickup or stop above to tag new cargo with that commodity / destination.
                </div>
              )}

              {isEditing && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    marginTop: 10,
                    display: "grid",
                    gap: 8,
                    borderTop: `1px solid ${C.panelEdge}`,
                    paddingTop: 10,
                  }}
                >
                  <input
                    value={m.name}
                    placeholder="Contract name"
                    onChange={(e) => updateMission(m.id, { name: e.target.value })}
                    style={inputStyle}
                  />

                  <div style={formGroupLabel}>
                    Pickups <span style={{ color: C.steel }}>· {target} SCU total</span>
                  </div>
                  {m.pickups.map((p, i) => (
                    <PickupRow
                      key={p.id || i}
                      p={p}
                      i={i}
                      onChange={(patch) => setMissionPickup(m.id, i, patch)}
                      onRemove={() => removeMissionPickup(m.id, i)}
                      removeDisabled={m.pickups.length === 1}
                    />
                  ))}
                  <button onClick={() => addMissionPickup(m.id)} style={addRowBtn}>
                    + Add pickup
                  </button>

                  <div style={formGroupLabel}>Destinations</div>
                  {m.destinations.map((d, i) => (
                    <div key={d.id || i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={stopNumStyle}>{i + 1}</span>
                      <div style={{ flex: "1 1 auto" }}>
                        <AutocompleteInput
                          value={d.location}
                          placeholder={`Stop ${i + 1}`}
                          options={LOCATIONS}
                          onChange={(v) => setMissionDest(m.id, i, { location: v })}
                        />
                      </div>
                      <button
                        onClick={() => removeMissionDest(m.id, i)}
                        disabled={m.destinations.length === 1}
                        style={rowDelBtn(m.destinations.length === 1)}
                        title="Remove destination"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  <button onClick={() => addMissionDest(m.id)} style={addRowBtn}>
                    + Add destination
                  </button>
                </div>
              )}

              {isSel && (
                <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingId(isEditing ? null : m.id);
                    }}
                    style={{
                      ...smallBtn(C.steel),
                      ...(isEditing ? { background: C.steel, color: "#0C1117" } : {}),
                    }}
                  >
                    {isEditing ? "Done" : "Edit"}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      markDelivered(m.id);
                    }}
                    style={smallBtn(m.color)}
                  >
                    Delivered
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (armed === `rm-${m.id}`) {
                        setArmed(null);
                        removeMission(m.id);
                      } else {
                        arm(`rm-${m.id}`);
                      }
                    }}
                    style={{
                      ...smallBtn(C.red),
                      background: armed === `rm-${m.id}` ? C.red : "transparent",
                      color: armed === `rm-${m.id}` ? "#0C1117" : C.red,
                    }}
                  >
                    {armed === `rm-${m.id}` ? "Confirm?" : "Remove"}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {deliveredMissions.length > 0 && (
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
          {deliveredMissions.map((m) => (
            <div
              key={m.id}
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
                {m.name} · {missionScu(m)} SCU
              </span>
              <button onClick={() => removeMission(m.id)} style={smallBtn(C.steel)}>
                Clear
              </button>
            </div>
          ))}
        </div>
      )}

      {missions.length > 0 && (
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
          {/* left column: header + load bar + contracts */}
          <div style={{ flex: "1 1 380px", minWidth: 320, maxWidth: 520 }}>
            <div
              style={{
                paddingBottom: 16,
                marginBottom: 16,
                borderBottom: `1px solid ${C.panelEdge}`,
              }}
            >
              {headerInner}
            </div>
            {contractsPanel}
          </div>

          {/* right column: grid + vertical controls */}
          <div
            style={{
              flex: "0 1 auto",
              display: "flex",
              gap: 16,
              alignItems: "flex-start",
            }}
          >
            <div style={{ width: gridWidth }}>
              {deckBody}
              {statusLine}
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
              {renderModeButtons(true)}
              {mode === "box" && renderBoxControls()}
              {renderLayerTabs(true)}
              {renderLabelToggle()}
              {renderZoomControl()}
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

      {/* Header */}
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
        {/* ---- Contracts panel ---- */}
        <div style={{ flex: "1 1 300px", minWidth: 280 }}>{contractsPanel}</div>

        {/* ---- Deck grid ---- */}
        <section style={{ flex: "0 1 300px", margin: "0 auto", width: "100%", maxWidth: 320 }}>
          {renderModeButtons(false)}
          {mode === "box" && <div style={{ marginBottom: 10 }}>{renderBoxControls()}</div>}
          <div style={{ marginBottom: 10 }}>{renderLayerTabs(false)}</div>
          <div style={{ marginBottom: 10 }}>{renderLabelToggle()}</div>
          {deckBody}
          {statusLine}
        </section>
      </main>
    </div>
  );
}

function AutocompleteInput({ value, onChange, placeholder, options }) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1); // keyboard-focused option index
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
  // exact match already chosen — nothing to suggest
  if (filtered.length === 1 && filtered[0].toLowerCase() === q) filtered = [];
  filtered = filtered.slice(0, 8);
  const maxIdx = filtered.length - 1;

  // keep the highlighted option scrolled into view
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

// ship picker dropdown in the header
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

// ---- contract-form styles ----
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

// numbered stop marker in the contract form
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

// check-off box for a single stop delivery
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

// numbered stop chip in a contract card (highlights when it's the active stop)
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
