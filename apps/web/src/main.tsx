import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import "./index.css";
import { registerServiceWorker } from "./pwa/registerServiceWorker.js";

// Offline PWA (M2 R-6): no-op in dev/tests — production browser only.
registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
