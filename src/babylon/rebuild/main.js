import { Engine } from "@babylonjs/core/Engines/engine";
import { CONFIG } from "../../core/config.js";
import { autoLoad } from "../../core/autoload.js";
import * as bakedStore from "../../terrain/BakedStore.js";
import { createWorldScene } from "./Scene.js";
import { createWorldCamera } from "./Camera.js";
import { WorldTerrain } from "./Terrain.js";
import { WorldTrees } from "./Trees.js";

const canvas = document.createElement("canvas");
canvas.id = "babylon-world";
canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none";
document.body.appendChild(canvas);

const panel = document.createElement("div");
panel.style.cssText = "position:fixed;z-index:20;left:14px;top:14px;max-width:min(390px,calc(100vw - 28px));padding:11px 14px;border:1px solid #ffffff35;border-radius:10px;background:#17283bdc;color:#fff;font:12px/1.5 system-ui;pointer-events:none";
panel.innerHTML = "<strong>MEADOWS · WORLD REBUILD</strong><div id='world-status'>Starting Babylon renderer…</div><div id='world-stats' style='opacity:.72;margin-top:5px'></div><div style='opacity:.62;margin-top:7px;font-size:11px'>WASD move · mouse drag look · Shift faster</div>";
document.body.appendChild(panel);
const status = panel.querySelector("#world-status");
const stats = panel.querySelector("#world-stats");

async function start() {
  // Start with WebGL 2 only. WebGPU is intentionally excluded from this clean baseline.
  const engine = new Engine(canvas, false, {
    preserveDrawingBuffer: false,
    stencil: false,
    powerPreference: "high-performance",
    disableWebGL2Support: false
  });
  engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.25));
  const scene = createWorldScene(engine);
  const camera = createWorldCamera(scene, canvas);
  const terrain = new WorldTerrain(scene);
  const trees = new WorldTrees(scene, terrain, camera, import.meta.env.BASE_URL || "./");

  let lastTerrainUpdate = 0;
  let lastStatsUpdate = 0;
  let lastMove = camera.position.clone();
  let treeLoadStarted = false;
  let fpsFrames = 0, fps = 0, fpsAt = performance.now();

  status.textContent = "Babylon WebGL · checking local terrain data";
  const dataBase = (import.meta.env.BASE_URL || "./") + "data/";
  const bases = [dataBase, CONFIG.dataUrl].filter(Boolean);
  await autoLoad(
    [{ name: "terrain", store: bakedStore, file: "meadows-terrain-pack.bin.gz", bases }],
    message => { status.textContent = message; }
  );
  terrain.update(camera.position.x, camera.position.z);
  status.textContent = "Babylon WebGL · terrain streaming";
  trees.load().then(message => {
    status.textContent = "Terrain streaming · " + message;
    treeLoadStarted = true;
  }).catch(error => {
    console.error("Tree loading failed:", error);
    status.textContent = "Trees unavailable: " + (error?.message || String(error));
  });

  engine.runRenderLoop(() => {
    const now = performance.now();
    if (now - lastTerrainUpdate > 400) {
      terrain.update(camera.position.x, camera.position.z);
      lastTerrainUpdate = now;
    }
    if (treeLoadStarted) trees.update(now);
    if (now - lastMove > 0) {
      const dx = camera.position.x - lastMove.x;
      const dz = camera.position.z - lastMove.z;
      if (dx * dx + dz * dz > 0.0001) {
        camera.speed = (engine.getInputElement()?.ownerDocument?.activeElement === canvas) ? 38 : 38;
        lastMove.copyFrom(camera.position);
      }
    }
    scene.render();
    fpsFrames++;
    if (now - fpsAt >= 1000) {
      fps = Math.round(fpsFrames * 1000 / (now - fpsAt));
      fpsFrames = 0;
      fpsAt = now;
    }
    if (now - lastStatsUpdate > 500) {
      stats.textContent = fps + " FPS · " + terrain.stats() + " · " + trees.stats();
      lastStatsUpdate = now;
    }
  });

  window.addEventListener("resize", () => engine.resize());
  window.dispatchEvent(new CustomEvent("meadows:ready"));
}

start().catch(error => {
  console.error("World rebuild failed:", error);
  status.textContent = "Startup failed: " + (error?.message || String(error));
  window.dispatchEvent(new CustomEvent("meadows:error", { detail: error?.message || String(error) }));
});
