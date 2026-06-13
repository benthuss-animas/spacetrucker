import { useState, useEffect, useRef, useMemo, useCallback } from "react";

// ---- Real Taurus geometry (derived from sc-cargo.space grid viewer) ----
// Main hold: 14 long x 4 wide x 3 high = 168 SCU
// Shielded hold: 6 SCU (modeled 3 long x 2 wide x 1 high)
const MAIN = { cols: 4, rows: 14, layers: 3 };
const MAIN_PER_LAYER = MAIN.cols * MAIN.rows; // 56
const MAIN_TOTAL = MAIN_PER_LAYER * MAIN.layers; // 168
const SHIELD = { cols: 2, rows: 3 };
const SHIELD_TOTAL = SHIELD.cols * SHIELD.rows; // 6
const CAPACITY = MAIN_TOTAL + SHIELD_TOTAL; // 174
const SHIELD_BASE = MAIN_TOTAL; // shielded cells: 168..173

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

const STORAGE_KEY = "taurus-manifest-v3";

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

const LAYER_LABELS = ["FLOOR", "MID", "TOP"];

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

// ---- index helpers ----
function mainIdx(layer, row, col) {
  return layer * MAIN_PER_LAYER + row * MAIN.cols + col;
}
function shieldIdx(row, col) {
  return SHIELD_BASE + row * SHIELD.cols + col;
}
function decodeIdx(idx) {
  if (idx >= SHIELD_BASE) {
    const i = idx - SHIELD_BASE;
    return { grid: "shield", layer: 0, row: Math.floor(i / SHIELD.cols), col: i % SHIELD.cols };
  }
  const layer = Math.floor(idx / MAIN_PER_LAYER);
  const i = idx % MAIN_PER_LAYER;
  return { grid: "main", layer, row: Math.floor(i / MAIN.cols), col: i % MAIN.cols };
}

// All cell indices a box occupies. Returns null if out of bounds.
function boxCellIndices(box) {
  const [lenRaw, widRaw, h] = BOX_DIMS[box.size];
  const len = box.rot ? widRaw : lenRaw;
  const wid = box.rot ? lenRaw : widRaw;
  const out = [];
  if (box.grid === "shield") {
    if (h > 1) return null;
    if (box.row + len > SHIELD.rows || box.col + wid > SHIELD.cols) return null;
    for (let r = 0; r < len; r++)
      for (let c = 0; c < wid; c++) out.push(shieldIdx(box.row + r, box.col + c));
    return out;
  }
  if (box.layer + h > MAIN.layers) return null;
  if (box.row + len > MAIN.rows || box.col + wid > MAIN.cols) return null;
  for (let l = 0; l < h; l++)
    for (let r = 0; r < len; r++)
      for (let c = 0; c < wid; c++)
        out.push(mainIdx(box.layer + l, box.row + r, box.col + c));
  return out;
}

export default function TaurusManifest() {
  const [missions, setMissions] = useState([]);
  const [cells, setCells] = useState({}); // freehand: { cellIndex: missionId }
  const [boxes, setBoxes] = useState([]); // stamped: {id, missionId, size, rot, grid, layer, row, col}
  const [selectedId, setSelectedId] = useState(null);
  const [layer, setLayer] = useState(0); // 0..2 main, 3 = shielded
  const [mode, setMode] = useState("paint"); // "paint" | "box"
  const [boxSize, setBoxSize] = useState(4);
  const [boxRot, setBoxRot] = useState(false);
  const [placeMsg, setPlaceMsg] = useState(null);
  const [form, setForm] = useState({ name: "", dest: "", commodity: "", scu: "" });
  const [showForm, setShowForm] = useState(false);
  const [loaded, setLoaded] = useState(false);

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

  // ---- load / save ----
  useEffect(() => {
    (async () => {
      try {
        const result = await window.storage.get(STORAGE_KEY);
        if (result && result.value) {
          const data = JSON.parse(result.value);
          setMissions(data.missions || []);
          setCells(data.cells || {});
          setBoxes(data.boxes || []);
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
        await window.storage.set(STORAGE_KEY, JSON.stringify({ missions, cells, boxes }));
      } catch (e) {
        console.error("Save failed", e);
      }
    }, 500);
    return () => clearTimeout(saveTimer.current);
  }, [missions, cells, boxes, loaded]);

  function flash(msg) {
    setPlaceMsg(msg);
    if (msgTimer.current) clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => setPlaceMsg(null), 1800);
  }

  // ---- combined occupancy: cellIdx -> {missionId, boxId, size, anchorOnLayer} ----
  const occ = useMemo(() => {
    const map = {};
    for (const [k, v] of Object.entries(cells)) {
      map[k] = { missionId: v, boxId: null };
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
          boxId: b.id,
          size: b.size,
          anchor: anchors.has(i),
        };
      }
    }
    return map;
  }, [cells, boxes]);

  const totalAllocated = Object.keys(occ).length;
  const missionById = Object.fromEntries(missions.map((m) => [m.id, m]));
  const selected = selectedId ? missionById[selectedId] : null;

  const allocFor = useCallback(
    (id) => Object.values(occ).filter((o) => o.missionId === id).length,
    [occ]
  );

  // ---- mission actions ----
  function addMission() {
    const scu = parseInt(form.scu, 10);
    if (!form.name.trim() || !scu || scu < 1) return;
    const used = new Set(missions.map((m) => m.color));
    const color =
      MISSION_COLORS.find((c) => !used.has(c)) ||
      MISSION_COLORS[missions.length % MISSION_COLORS.length];
    const m = {
      id: uid(),
      name: form.name.trim(),
      dest: form.dest.trim(),
      commodity: form.commodity.trim(),
      scu,
      color,
      delivered: false,
    };
    setMissions((prev) => [...prev, m]);
    setSelectedId(m.id);
    setForm({ name: "", dest: "", commodity: "", scu: "" });
    setShowForm(false);
  }

  function clearMissionCargo(id) {
    setCells((prev) => {
      const next = {};
      for (const [k, v] of Object.entries(prev)) if (v !== id) next[k] = v;
      return next;
    });
    setBoxes((prev) => prev.filter((b) => b.missionId !== id));
  }

  function markDelivered(id) {
    clearMissionCargo(id);
    setMissions((prev) => prev.map((m) => (m.id === id ? { ...m, delivered: true } : m)));
    if (selectedId === id) setSelectedId(null);
  }

  function removeMission(id) {
    clearMissionCargo(id);
    setMissions((prev) => prev.filter((m) => m.id !== id));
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
      if (!o) setCells((prev) => ({ ...prev, [idx]: selectedId }));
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
    if (mode === "box" || !dragRef.current.active) return;
    const idx = cellFromPoint(e.clientX, e.clientY);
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
  const isShielded = layer === 3;

  const layerScu = (ln) => {
    let count = 0;
    if (ln === 3) {
      for (let i = SHIELD_BASE; i < CAPACITY; i++) if (occ[i]) count++;
    } else {
      for (let i = ln * MAIN_PER_LAYER; i < (ln + 1) * MAIN_PER_LAYER; i++) if (occ[i]) count++;
    }
    return count;
  };

  const fpLen = boxRot ? BOX_DIMS[boxSize][1] : BOX_DIMS[boxSize][0];
  const fpWid = boxRot ? BOX_DIMS[boxSize][0] : BOX_DIMS[boxSize][1];
  const fpH = BOX_DIMS[boxSize][2];

  // ---- render one grid ----
  function renderGrid(cols, rows, baseOf, belowBaseOf) {
    const count = cols * rows;
    return (
      <div
        onPointerDown={onGridPointerDown}
        onPointerMove={onGridPointerMove}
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
            stack = [0, 1, 2].map((l) => {
              const so = occ[mainIdx(l, row, col)];
              return so && missionById[so.missionId] ? missionById[so.missionId].color : null;
            });
            if (!stack.some(Boolean)) stack = null;
          }
          return (
            <div
              key={idx}
              data-idx={idx}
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
              {o && o.anchor && (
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
              )}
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
            </div>
          );
        })}
      </div>
    );
  }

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
        <div style={{ maxWidth: 880, margin: "0 auto" }}>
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
            <span style={{ color: C.amber }}>RSI</span> Constellation Taurus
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
            Cargo Manifest · Main 14×4×3 · Shielded 6 SCU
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
        </div>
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
        <section style={{ flex: "1 1 300px", minWidth: 280 }}>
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
              <AutocompleteInput
                value={form.dest}
                placeholder="Destination (e.g. Everus Harbor)"
                options={LOCATIONS}
                onChange={(v) => setForm((f) => ({ ...f, dest: v }))}
              />
              <AutocompleteInput
                value={form.commodity}
                placeholder="Commodity (e.g. Stims)"
                options={COMMODITIES}
                onChange={(v) => setForm((f) => ({ ...f, commodity: v }))}
              />
              <input
                value={form.scu}
                placeholder="Total SCU"
                inputMode="numeric"
                onChange={(e) =>
                  setForm((f) => ({ ...f, scu: e.target.value.replace(/\D/g, "") }))
                }
                style={inputStyle}
              />
              <button
                onClick={addMission}
                disabled={!form.name.trim() || !parseInt(form.scu, 10)}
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
                  opacity: !form.name.trim() || !parseInt(form.scu, 10) ? 0.4 : 1,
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
              const isSel = selectedId === m.id;
              const over = alloc > m.scu;
              const full = alloc === m.scu;
              return (
                <div
                  key={m.id}
                  onClick={() => setSelectedId(isSel ? null : m.id)}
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
                      {alloc}/{m.scu} SCU{over ? " OVER" : ""}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: C.steel, marginTop: 2 }}>
                    {m.commodity || "—"} → {m.dest || "—"}
                  </div>
                  {isSel && (
                    <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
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
                    {m.name} · {m.scu} SCU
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

        {/* ---- Deck grid ---- */}
        <section style={{ flex: "0 1 300px", margin: "0 auto", width: "100%", maxWidth: 320 }}>
          {/* mode toggle */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: 4,
              marginBottom: 8,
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

          {/* box controls */}
          {mode === "box" && (
            <div style={{ marginBottom: 10 }}>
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
          )}

          {/* layer tabs */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr 1.4fr",
              gap: 4,
              marginBottom: 10,
            }}
          >
            {[0, 1, 2, 3].map((ln) => {
              const active = layer === ln;
              const label = ln === 3 ? "SHIELDED" : LAYER_LABELS[ln];
              const used = layerScu(ln);
              const cap = ln === 3 ? SHIELD_TOTAL : MAIN_PER_LAYER;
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

          {!isShielded ? (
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
              <div style={{ maxWidth: 140, margin: "0 auto" }}>
                {renderGrid(SHIELD.cols, SHIELD.rows, SHIELD_BASE, null)}
              </div>
            </>
          )}

          {/* status line */}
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
              mode === "box" ? (
                <>
                  Stamping {boxSize} SCU boxes for{" "}
                  <span style={{ color: selected.color, fontWeight: 600 }}>{selected.name}</span> — tap
                  empty cells to place. Tall boxes auto-fill the layers above.
                </>
              ) : (
                <>
                  Painting{" "}
                  <span style={{ color: selected.color, fontWeight: 600 }}>{selected.name}</span> — drag to
                  assign, drag over its own cells to erase.
                </>
              )
            ) : (
              <>Select a contract to place its cargo. 1 cell = 1 SCU · 174 total.</>
            )}
            {!isShielded && !placeMsg && (
              <div style={{ marginTop: 4, fontSize: 11 }}>
                Pips on each cell read the column stack, Floor → Top.
                {layer > 0 ? " Hatched cells show cargo on the layer below." : ""}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function AutocompleteInput({ value, onChange, placeholder, options }) {
  const [open, setOpen] = useState(false);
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

  return (
    <div style={{ position: "relative" }}>
      <input
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        style={inputStyle}
      />
      {open && filtered.length > 0 && (
        <div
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
          {filtered.map((opt) => (
            <div
              key={opt}
              onPointerDown={(e) => {
                e.preventDefault();
                onChange(opt);
                setOpen(false);
              }}
              style={{
                padding: "9px 10px",
                fontSize: 13,
                color: "#E8EFF6",
                cursor: "pointer",
                borderBottom: "1px solid #1B232E",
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
