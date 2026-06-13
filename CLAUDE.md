# SC Cargo Manifest

A single-page React app for planning cargo loadouts on Star Citizen hauling ships (currently the RSI Constellation Taurus and the Argo RAFT, picked from a dropdown). Players log hauling contracts, then paint or stamp cargo boxes onto a visual deck grid of the ship's holds so they know what to unload at each stop.

## Commands

- `npm run dev` — start the Vite dev server
- `npm run build` — production build to `dist/`
- `npm run preview` — serve the production build locally

No tests or linting are configured.

## Architecture

- Vite + React (plain JSX, no TypeScript). Entry: [index.html](index.html) → [src/main.jsx](src/main.jsx) → [src/taurus-manifest.jsx](src/taurus-manifest.jsx).
- The entire app lives in `src/taurus-manifest.jsx` as one default-exported `TaurusManifest` component, plus a small `AutocompleteInput` helper. All styling is inline style objects (palette in the `C` constant); fonts load via Google Fonts `@import` in an inline `<style>` tag.

## Key domain concepts

- **Ships** are defined in the `SHIPS` registry at the top of `taurus-manifest.jsx`. Each ship is one stackable `main` hold (`{cols, rows, layers}`) plus an optional flat `shield` hold (`{cols, rows}`, or `null`). Taurus: main 14×4×3 (168 SCU) + shielded 3×2 (6 SCU) = 174. Argo RAFT: main 12 rows × 8 cols × 2 layers (192 SCU), no shielded hold. 1 grid cell = 1 SCU. The selected ship's id lives in `shipId` state; `makeGeo(ship)` derives every geometry constant + index helper for it, memoized as `geo` and destructured back to the names the component already uses (`MAIN`, `SHIELD`, `mainIdx`, `decodeIdx`, `CAPACITY`, etc.) so call sites stay ship-agnostic. Layer tabs (`FLOOR…TOP` + `SHIELDED` if present) and capacity are all derived from `geo`.
- **Cell indexing** is a flat integer, scoped to the active ship: main-hold cells are `0..(mainTotal-1)` (`mainIdx(layer,row,col)`), shielded cells follow at `shieldBase..(capacity-1)` (`shieldIdx`). `decodeIdx` reverses it; `boxCellIndices` returns every cell a box covers (or `null` if out of bounds, including shield boxes on a ship with no shield). These helpers are closures returned by `makeGeo`, so they always match the active ship.
- **Two placement systems** that compose into one occupancy map (`occ` memo): freehand-painted `cells` (`{cellIdx: missionId}`) and stamped `boxes` (sized SCU containers with position/rotation, `BOX_DIMS` maps SCU size → footprint). Boxes taller than 1 auto-occupy layers above; erasing any cell of a box removes the whole box.
- **Missions** (contracts) have name/destination/commodity/SCU/color; colors auto-assign from `MISSION_COLORS`. Destructive actions (reset, remove) use a two-tap "armed" confirm pattern.

## Persistence

The component was written for the Claude artifact runtime and calls `window.storage.get/set` (async). `src/main.jsx` shims that API onto `localStorage` — keep the shim in sync if the component starts using more of the storage API. State persists under the key `taurus-manifest-v5`, debounced 500 ms; bump the version suffix if the saved shape changes incompatibly.

Persistence is **per ship**: the saved blob is `{ activeShip, ships: { [shipId]: {missions, cells, boxes} } }`. The active ship's manifest lives in the `missions`/`cells`/`boxes` state; the other ships' manifests sit in the `shipStore` ref. Switching ships (`switchShip`) stashes the current working state into `shipStore` and loads the target's. On load, older single-ship keys (`taurus-manifest-v4`, then `-v3`) are migrated into the Taurus slot via `hydrate`.
