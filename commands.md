# Commands

All commands are run from the project root.

## Dev server

Easiest way: double-click `Start Dev Server.bat` in the project folder. It starts the server and opens the app in your browser automatically.

Or from a terminal:

```
npm run dev
```

Starts the Vite dev server with hot reload, usually at http://localhost:5173 (the exact URL is printed in the terminal). Press `q` or `Ctrl+C` to stop. Use `npm run dev -- --host` if you want to open the app from another device (e.g. your phone) on the same network.

## Production build

```
npm run build
```

Builds the optimized site into `dist/`.

## Preview the production build

```
npm run preview
```

Serves the `dist/` folder locally so you can check the production build before deploying. Run `npm run build` first.

## Setup (first time only)

```
npm install
```

Installs dependencies into `node_modules/`. Needed after cloning or if `package.json` changes.
