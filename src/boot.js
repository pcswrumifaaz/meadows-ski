const showStartupError = error => {
  console.error("Application startup failed:", error);
  const message = document.createElement("pre");
  message.style.cssText = "position:fixed;inset:20px;padding:18px;background:#182432;color:#fff;white-space:pre-wrap;z-index:9999";
  message.textContent = "Application startup failed: " + (error?.stack || error?.message || String(error));
  document.body.appendChild(message);
  window.dispatchEvent(new CustomEvent("meadows:error", { detail: error?.message || String(error) }));
};

const badge = document.createElement("div");
badge.textContent = "MEADOWS BABYLON · BUILD 50 · STARTING";
badge.style.cssText = "position:fixed;z-index:1000;top:12px;right:12px;padding:8px 11px;border-radius:8px;background:#17283bdc;color:white;font:700 10px system-ui;letter-spacing:.06em;pointer-events:none";
document.body.appendChild(badge);
window.addEventListener("meadows:ready", () => { badge.textContent = "MEADOWS BABYLON · BUILD 50 · READY"; });
window.addEventListener("meadows:error", e => { badge.textContent = "MEADOWS BABYLON · BUILD 50 · ERROR"; badge.title = e.detail || "Startup failed"; });

import("./babylon/rebuild/main.js").catch(showStartupError);
