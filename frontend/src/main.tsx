import "./zodConfig";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App, prefetchPages } from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { AppearanceProvider } from "./appearance/AppearanceProvider";
import { applyAppearance, loadAppearance } from "./appearance/appearance";
import { mayReloadForNewBuild } from "./chunkReload";
import "@fontsource-variable/manrope";
// Every stylesheet, once, in cascade order: base, then pages, then theme overrides.
import "./styles.css";
import "./board.css";
import "./game.css";
import "./history.css";
import "./appearance.css";
import "./leaderboard.css";
import "./profile.css";
import "./themes.css";

// Apply saved colours before the first paint so there is no flash of the default theme.
applyAppearance(loadAppearance());

// Once the first page is up, fetch the other pages' chunks while the browser is idle, so a later visit does not wait
// for them (or fail offline).
let prefetching = false;
window.addEventListener("load", () => (window.requestIdleCallback ?? setTimeout)(() => {
  prefetching = true;
  void prefetchPages().then(() => { prefetching = false; });
}));

// Keyed by this build's entry file, so a chunk that is missing from it cannot loop reloads. No reload while the
// prefetch runs (the user may be typing): a page that fails then shows its own message, and a later visit retries.
window.addEventListener("vite:preloadError", () => {
  if (!prefetching && mayReloadForNewBuild(`chunk-reload:${import.meta.url}`)) location.reload();
});

const root = document.getElementById("root");
if (!root) throw new Error("Application root is missing");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AppearanceProvider><AuthProvider><App /></AuthProvider></AppearanceProvider>
    </BrowserRouter>
  </StrictMode>,
);
