const showStartupError = error => {
  console.error("Application startup failed:", error);
  const message = document.createElement("pre");
  message.style.cssText = "position:fixed;inset:20px;padding:18px;background:#182432;color:#fff;white-space:pre-wrap;z-index:9999";
  message.textContent = "Application startup failed: " + (error?.message || String(error));
  document.body.appendChild(message);
};

const params = new URLSearchParams(location.search);
const useBabylon = params.get("engine") === "babylon";
const appVersion = "0.2.0";
const buildType = import.meta.env.DEV ? "DEV BUILD" : "PRODUCTION BUILD";

// Keep the active 3D engine unmistakable while testing both renderers.
const engineBadge = document.createElement("div");
engineBadge.id = "active-renderer-badge";
engineBadge.textContent = (useBabylon ? "BABYLON.JS" : "THREE.JS") + " · v" + appVersion + " · " + buildType;
engineBadge.style.cssText = [
  "position:fixed",
  "z-index:1000",
  "top:14px",
  "right:14px",
  "padding:9px 13px",
  "border:1px solid " + (useBabylon ? "rgba(190,165,255,.65)" : "rgba(130,205,255,.65)"),
  "border-radius:10px",
  "background:" + (useBabylon ? "rgba(65,35,115,.9)" : "rgba(15,65,100,.9)"),
  "box-shadow:0 5px 22px rgba(0,0,0,.28)",
  "color:#fff",
  "font:800 12px/1.2 system-ui,sans-serif",
  "letter-spacing:.09em",
  "pointer-events:none",
  "backdrop-filter:blur(12px)"
].join(";");
document.body.appendChild(engineBadge);

if (useBabylon) {
  import("./babylon/main.js").catch(showStartupError);
} else {
  import("./main.js").catch(showStartupError);
}
