# SC Cargo Manifest

A single-page React app for planning cargo loadouts on Star Citizen hauling ships (currently the RSI Constellation Taurus, the Argo RAFT, and the RSI Hermes, picked from a dropdown). Players log hauling contracts as **deliveries** (commodity + SCU → drop-off); the app rolls those up into **destinations** (stops) showing how much of each item goes where, then they paint or stamp cargo boxes onto a visual deck grid colored **by destination** so they know which cells to unload at each stop.

> Model note: the app is organized around **destinations**, not missions — the deck grid is loaded and colored by where each stop unloads, not by which contract the cargo came from. (An earlier mission-painted model existed before the `destination-loadout` work was merged into `main`; it's now fully superseded.)

## Commands

- `npm run dev` — start the Vite dev server
- `npm run build` — production build to `dist/`
- `npm run preview` — serve the production build locally

No tests or linting are configured.

## Architecture

- Vite + React (plain JSX, no TypeScript). Entry: [index.html](index.html) → [src/main.jsx](src/main.jsx) → [src/taurus-manifest.jsx](src/taurus-manifest.jsx).
- The entire app lives in `src/taurus-manifest.jsx` as one default-exported `TaurusManifest` component, plus a small `AutocompleteInput` helper. All styling is inline style objects (palette in the `C` constant); fonts load via Google Fonts `@import` in an inline `<style>` tag.

## Key domain concepts

- **Ships** are defined in the `SHIPS` registry at the top of `taurus-manifest.jsx`. Each ship is one stackable `main` hold (`{cols, rows, layers}`, plus an optional `aisle` column index — see below) plus an optional flat `shield` hold (`{cols, rows}`, or `null`). Taurus: main 14×4×3 (168 SCU) + shielded 3×2 (6 SCU) = 174. Argo RAFT: main 12 rows × 8 cols × 2 layers (192 SCU), no shielded hold. RSI Hermes: main 8 cols × 12 rows × 3 layers (288 SCU), no shielded hold, with `aisle: 4` for a visual-only center gap that splits the deck into two 4-wide lanes (capacity and cell indexing are unaffected — all cells stay usable; `renderGrid` just inserts a fixed gap track + a transparent spacer per row when `main.aisle` is set). 1 grid cell = 1 SCU. The selected ship's id lives in `shipId` state; `makeGeo(ship)` derives every geometry constant + index helper for it, memoized as `geo` and destructured back to the names the component already uses (`MAIN`, `SHIELD`, `mainIdx`, `decodeIdx`, `CAPACITY`, etc.) so call sites stay ship-agnostic. Layer tabs (`FLOOR…TOP` + `SHIELDED` if present) and capacity are all derived from `geo`.
- **Cell indexing** is a flat integer, scoped to the active ship: main-hold cells are `0..(mainTotal-1)` (`mainIdx(layer,row,col)`), shielded cells follow at `shieldBase..(capacity-1)` (`shieldIdx`). `decodeIdx` reverses it; `boxCellIndices` returns every cell a box covers (or `null` if out of bounds, including shield boxes on a ship with no shield). These helpers are closures returned by `makeGeo`, so they always match the active ship.
- **Two placement systems** that compose into one occupancy map (`occ` memo): freehand-painted `cells` (`{cellIdx: {dest}}`) and stamped `boxes` (sized SCU containers with position/rotation + a `dest` key, `BOX_DIMS` maps SCU size → footprint). Boxes taller than 1 auto-occupy layers above; erasing any cell of a box removes the whole box. The placement "brush" is the selected destination (`selectedDest`, a `destKey`), not a contract — cells/boxes carry only a `dest` key, so the grid is spatial-by-stop with no per-cell commodity.
- **Contracts** are the input layer: `{ id, name, deliveries: [{ id, commodity, scu, pickup, dest, delivered }] }`. Multi-stop = multiple deliveries with different `dest`. Contracts are not colored or placed directly.
- **Destinations (stops)** are *derived*, not stored: the `destAgg` memo groups every non-delivered delivery across all contracts by `destKey(loc)` (case-insensitively normalized location) into `{ name, totalScu, commodities: {name: scu}, contractIds }`. So the same drop-off across different contracts aggregates into one stop. `canonicalName` picks display spelling from `LOCATIONS`.
- **Route ordering**: `route` state is an ordered array of `destKey`s (the unload sequence); an effect reconciles it with the live `destAgg` keys (preserve order, append new, drop gone). Stop **color and number come from route index** (`DEST_COLORS[i]`, `ord = i+1`) computed in the `destinations` memo — so reordering recolors/renumbers already-placed cargo automatically. `placedByDest` counts `occ` cells per stop for the placed/total SCU readout. Marking a stop delivered (`deliverStop`) flags all its deliveries and clears its deck cargo; per-delivery checkboxes toggle `delivered`.
- Destructive actions (reset, remove contract, deliver stop) use a two-tap "armed" confirm pattern.

## Persistence

The component was written for the Claude artifact runtime and calls `window.storage.get/set` (async). `src/main.jsx` shims that API onto `localStorage` — keep the shim in sync if the component starts using more of the storage API. State persists under the key `sc-cargo-manifest-dest-v1`, debounced 500 ms; bump the version suffix if the saved shape changes incompatibly. (This key is intentionally distinct from the older mission-model key `taurus-manifest-v5`, so a browser that used the earlier model won't clobber this one; there is no migration — the destination model starts fresh.)

Persistence is **per ship**: the saved blob is `{ activeShip, ships: { [shipId]: {contracts, cells, boxes, route} } }`. The active ship's manifest lives in the `contracts`/`cells`/`boxes`/`route` state; the other ships' manifests sit in the `shipStore` ref. Switching ships (`switchShip`) stashes the current working state into `shipStore` and loads the target's. `hydrate`/`normalizeContract` normalize a saved blob on load.
