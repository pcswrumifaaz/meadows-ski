const params = new URLSearchParams(location.search);
const entry = params.get("engine") === "babylon" ? "./babylon/main.js" : "./main.js";
import(entry).catch(error => {
  console.error("Application startup failed:", error);
  const message = document.createElement("pre");
  message.style.cssText = "position:fixed;inset:20px;padding:18px;background:#182432;color:#fff;white-space:pre-wrap;z-index:9999";
  message.textContent = "Application startup failed: " + (error?.message || String(error));
  document.body.appendChild(message);
});
