# SC Cargo Manifest

A single-page React app for planning cargo loadouts on the RSI Constellation Taurus in Star Citizen. Players log hauling contracts, then paint or stamp cargo boxes onto a visual deck grid of the ship's holds so they know what to unload at each stop.

## Commands

- `npm run dev` — start the Vite dev server
- `npm run build` — production build to `dist/`
- `npm run preview` — serve the production build locally

No tests or linting are configured.

## Architecture

- Vite + React (plain JSX, no TypeScript). Entry: [index.html](index.html) → [src/main.jsx](src/main.jsx) → [src/taurus-manifest.jsx](src/taurus-manifest.jsx).
- The entire app lives in `src/taurus-manifest.jsx` as one default-exported `TaurusManifest` component, plus a small `AutocompleteInput` helper. All styling is inline style objects (palette in the `C` constant); fonts load via Google Fonts `@import` in an inline `<style>` tag.

## Key domain concepts

- **Ship geometry** is hardcoded at the top of `taurus-manifest.jsx`: main hold 14 rows × 4 cols × 3 layers (168 SCU) plus a 3×2×1 shielded hold (6 SCU), 174 SCU total. 1 grid cell = 1 SCU.
- **Cell indexing** is a flat integer: main-hold cells are `0..167` (`mainIdx(layer,row,col)`), shielded cells `168..173` (`shieldIdx`). `decodeIdx` reverses it; `boxCellIndices` returns every cell a box covers (or `null` if out of bounds).
- **Two placement systems** that compose into one occupancy map (`occ` memo): freehand-painted `cells` (`{cellIdx: missionId}`) and stamped `boxes` (sized SCU containers with position/rotation, `BOX_DIMS` maps SCU size → footprint). Boxes taller than 1 auto-occupy layers above; erasing any cell of a box removes the whole box.
- **Missions** (contracts) have name/destination/commodity/SCU/color; colors auto-assign from `MISSION_COLORS`. Destructive actions (reset, remove) use a two-tap "armed" confirm pattern.

## Persistence

The component was written for the Claude artifact runtime and calls `window.storage.get/set` (async). `src/main.jsx` shims that API onto `localStorage` — keep the shim in sync if the component starts using more of the storage API. State persists under the key `taurus-manifest-v3`, debounced 500 ms; bump the version suffix if the saved shape changes incompatibly.
