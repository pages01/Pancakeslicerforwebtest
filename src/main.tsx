import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./pancake-tokens.css";
import "./styles.css";
import "./pancake-shell.css";

document.documentElement.classList.add("orca-parity");

// GitHub Pages cannot configure COOP/COEP response headers directly. This
// same-origin service worker adds them so the threaded WebAssembly engine can
// use SharedArrayBuffer. The page reloads once after the worker takes control.
if (!import.meta.env.DEV && "serviceWorker" in navigator && location.protocol === "https:") {
  const reloadKey = "pancake-wasm-coi-reload";
  if (window.crossOriginIsolated) {
    sessionStorage.removeItem(reloadKey);
  } else {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + "coi-serviceworker.js", {
      scope: import.meta.env.BASE_URL
    }).then(() => {
      const reloadForIsolation = () => {
        if (sessionStorage.getItem(reloadKey) === "1") return;
        sessionStorage.setItem(reloadKey, "1");
        location.reload();
      };
      if (navigator.serviceWorker.controller) reloadForIsolation();
      else navigator.serviceWorker.addEventListener("controllerchange", reloadForIsolation, { once: true });
    }).catch(() => {
      // The app remains usable as a model viewer if the host blocks service workers.
    });
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
