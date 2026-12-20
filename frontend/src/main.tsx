import "./zodConfig";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { AppearanceProvider } from "./appearance/AppearanceProvider";
import { applyAppearance, loadAppearance } from "./appearance/appearance";
import "@fontsource-variable/manrope";
// Every stylesheet, once, in cascade order: base, then pages, then theme overrides.
import "./styles.css";
import "./board.css";
import "./history.css";
import "./appearance.css";
import "./leaderboard.css";
import "./profile.css";
import "./themes.css";

// Apply saved colours before the first paint so there is no flash of the default theme.
applyAppearance(loadAppearance());

// Pages load as separate chunks, and a redeploy deletes the old ones: an open tab reloads once to get the
// current build. Keyed by this build's entry file, so a chunk that is missing from it cannot loop reloads.
window.addEventListener("vite:preloadError", () => {
  const key = `chunk-reload:${import.meta.url}`;
  if (sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, "1");
  location.reload();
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
