import { Engine } from "@babylonjs/core/Engines/engine";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { CONFIG } from "../core/config.js";
import { autoLoad } from "../core/autoload.js";
import * as bakedStore from "../terrain/BakedStore.js";
import { createMeadowsScene } from "./scene.js";
import { createLighting, createTerrainMaterials } from "./systems/Lighting.js";
import { createCamera } from "./systems/Camera.js";
import { createTerrainRenderer } from "./systems/Terrain.js";
import { createTreeSystem } from "./systems/TreeField.js";
import { startGameLoop } from "./gameLoop.js";
import { DebugHud } from "./debugHud.js";

const canvas = document.createElement("canvas");
canvas.id = "babylon-canvas";
canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none";
document.body.appendChild(canvas);
const oldHud = document.getElementById("hud");
if (oldHud) oldHud.hidden = true;

const panel = document.createElement("div");
panel.style.cssText = "position:fixed;z-index:30;top:14px;left:14px;max-width:360px;padding:12px 15px;border:1px solid rgba(255,255,255,.22);border-radius:13px;background:rgba(17,31,47,.72);backdrop-filter:blur(18px);color:#f7fbff;font:12px/1.5 system-ui,sans-serif;pointer-events:none;box-shadow:0 10px 30px #0003";
panel.innerHTML = "<strong style='letter-spacing:.12em'>MEADOWS · RESORT SIM</strong><div id='babylon-status'>Starting renderer…</div><div id='babylon-stats' style='opacity:.7;margin-top:5px'></div><div style='opacity:.65;margin-top:8px;font-size:11px'>WASD move · mouse drag look · Shift faster · Ctrl slower · scroll zoom</div><div style='opacity:.5;margin-top:4px;font-size:10px'>Babylon is the primary renderer. Resort systems are being migrated into independent modules.</div>";
document.body.appendChild(panel);
const statusEl = panel.querySelector("#babylon-status");
const statsEl = panel.querySelector("#babylon-stats");

async function makeEngine() {
  const supported = await WebGPUEngine.IsSupportedAsync.catch(() => false);
  if (supported) {
    let gpu;
    try {
      gpu = new WebGPUEngine(canvas, { antialias: true, adaptToDeviceRatio: true, powerPreference: "high-performance" });
      await gpu.initAsync();
      return { engine: gpu, label: "WebGPU" };
    } catch (error) {
      if (gpu) gpu.dispose();
      statusEl.textContent = "WebGPU initialization failed; switching to WebGL.";
    }
  }
  return { engine: new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: true, powerPreference: "high-performance" }), label: "WebGL 2" };
}

async function start() {
  const result = await makeEngine();
  const engine = result.engine;
  engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.0));
  const { scene, skyDome } = createMeadowsScene(engine);
  createLighting(scene);
  const materials = createTerrainMaterials(scene);
  const camera = createCamera(scene, canvas);
  const terrain = createTerrainRenderer(scene, materials);
  const treeField = createTreeSystem(scene, terrain, camera);
  const debugHud = new DebugHud({ engine, scene, camera, terrain, treeField, rendererLabel: result.label });
  debugHud.setStage("Renderer ready; requesting terrain and OSM woodland");

  const base = (import.meta.env.BASE_URL || "./") + "data/";
  const bases = [base, CONFIG.dataUrl].filter(Boolean);
  statusEl.textContent = "Renderer: " + result.label + " · loading terrain and OSM woodland";

  autoLoad([{ name: "terrain", store: bakedStore, file: "meadows-terrain-pack.bin.gz", bases }],
    message => { statusEl.textContent = "Terrain: " + message; debugHud.setStage("Terrain: " + message); })
    .then(() => {
      terrain.update(camera.position.x, camera.position.z, true);
      statusEl.textContent = "Renderer: " + result.label + " · terrain streaming";
      debugHud.setStage("Terrain tiles streaming; OSM forest building");
    })
    .catch(error => {
      console.error("Baked terrain load failed:", error);
      statusEl.textContent = "Terrain unavailable: " + (error?.message || String(error));
      debugHud.addError("terrain load", error?.stack || error?.message || String(error));
    });

  treeField.load()
    .then(treeResult => {
      statusEl.textContent = "Renderer: " + result.label + " · " + treeResult.message;
      debugHud.setStage(treeResult.message);
    })
    .catch(error => {
      console.error("OSM woodland loading failed:", error);
      statusEl.textContent = "OSM woodland unavailable: " + (error?.message || String(error));
      debugHud.addError("OSM tree load", error?.stack || error?.message || String(error));
    });
  startGameLoop({ engine, scene, camera, skyDome, terrain, treeField, statusEl, statsEl, rendererLabel: result.label, debugHud });
}

start().catch(error => {
  console.error("Babylon application failed:", error);
  const message = error && error.message ? error.message : String(error);
  statusEl.textContent = "Renderer startup failed: " + message;
  window.dispatchEvent(new CustomEvent("meadows:error", { detail: message }));
});
