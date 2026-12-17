const showStartupError = error => {
  console.error("Application startup failed:", error);
  const message = document.createElement("pre");
  message.style.cssText = "position:fixed;inset:20px;padding:18px;background:#182432;color:#fff;white-space:pre-wrap;z-index:9999";
  message.textContent = "Application startup failed: " + (error?.message || String(error));
  document.body.appendChild(message);
};

const params = new URLSearchParams(location.search);
const useBabylon = params.get("engine") === "babylon";
const BUILD_VERSION = "BABYLON PREVIEW · 2026.12.17.41";

const engineBadge = document.createElement("div");
engineBadge.id = "active-renderer-badge";
const badgeName = useBabylon ? BUILD_VERSION : "THREE.JS · CURRENT BUILD";
engineBadge.textContent = badgeName + " · STARTING";
engineBadge.style.cssText = [
  "position:fixed","z-index:1000","top:14px","right:14px","padding:9px 13px",
  "border:1px solid rgba(255,255,255,.35)","border-radius:10px",
  "background:rgba(15,35,52,.92)","box-shadow:0 5px 22px rgba(0,0,0,.28)",
  "color:#fff","font:800 11px/1.35 system-ui,sans-serif","letter-spacing:.06em",
  "pointer-events:none","backdrop-filter:blur(12px)","max-width:calc(100vw - 28px)"
].join(";");
document.body.appendChild(engineBadge);
window.addEventListener("meadows:ready", () => {
  engineBadge.textContent = badgeName + " · READY";
  engineBadge.style.borderColor = "rgba(100,220,150,.8)";
});
window.addEventListener("meadows:error", event => {
  engineBadge.textContent = badgeName + " · ERROR";
  engineBadge.style.borderColor = "rgba(255,110,110,.9)";
  engineBadge.title = event.detail || "Startup failed";
});

if (useBabylon) {
  import("./babylon/main.js").catch(showStartupError);
} else {
  import("./main.js").catch(showStartupError);
}
