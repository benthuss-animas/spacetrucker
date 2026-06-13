import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import TaurusManifest from "./taurus-manifest.jsx";

// The component was written for the Claude artifact environment, which
// provides an async window.storage API. Back it with localStorage here.
if (!window.storage) {
  window.storage = {
    async get(key) {
      const value = localStorage.getItem(key);
      return value === null ? null : { value };
    },
    async set(key, value) {
      localStorage.setItem(key, value);
    },
    async delete(key) {
      localStorage.removeItem(key);
    },
  };
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <TaurusManifest />
  </StrictMode>
);
