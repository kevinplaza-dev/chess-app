import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { AppearanceProvider } from "./appearance/AppearanceProvider";
import { applyAppearance, loadAppearance } from "./appearance/appearance";
import "@fontsource-variable/manrope";
import "./styles.css";
import "./themes.css";

// Apply saved colours before the first paint so there is no flash of the default theme.
applyAppearance(loadAppearance());

const root = document.getElementById("root");
if (!root) throw new Error("Application root is missing");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <AppearanceProvider><AuthProvider><App /></AuthProvider></AppearanceProvider>
    </BrowserRouter>
  </StrictMode>,
);
