import { Engine } from "@babylonjs/core/Engines/engine";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Effect } from "@babylonjs/core/Materials/effect";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Axis } from "@babylonjs/core/Maths/math.axis";
import { BabylonTerrain } from "./TerrainView.js";
import { CONFIG } from "../core/config.js";
import { autoLoad } from "../core/autoload.js";
import * as bakedStore from "../terrain/BakedStore.js";
import * as treeStore from "../vegetation/TreeStore.js";

const canvas = document.createElement("canvas");
canvas.id = "babylon-canvas";
canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none";
document.body.appendChild(canvas);
const oldHud = document.getElementById("hud");
if (oldHud) oldHud.hidden = true;

const panel = document.createElement("div");
panel.style.cssText = "position:fixed;z-index:30;top:14px;left:14px;max-width:360px;padding:12px 15px;border:1px solid rgba(255,255,255,.22);border-radius:13px;background:rgba(17,31,47,.72);backdrop-filter:blur(18px);color:#f7fbff;font:12px/1.5 system-ui,sans-serif;pointer-events:none;box-shadow:0 10px 30px #0003";
panel.innerHTML = "<strong style='letter-spacing:.12em'>MEADOWS · BABYLON TEST</strong><div id='babylon-status'>Starting renderer…</div><div id='babylon-stats' style='opacity:.7;margin-top:5px'></div><div style='opacity:.65;margin-top:8px;font-size:11px'>WASD move · mouse drag look · Shift faster · Ctrl slower · scroll zoom</div><div style='opacity:.5;margin-top:4px;font-size:10px'>Terrain renderer prototype — skiing, lifts and weather are still on the Three.js porting list.</div>";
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

  const scene = new Scene(engine);
  // Match the Three.js project coordinate convention exactly: +X east, +Y up, -Z north.
  // Babylon defaults to left-handed coordinates, which makes the map orientation disagree
  // with the existing terrain, tree and lift data. Set this before creating any scene meshes.
  scene.useRightHandedSystem = true;
  // Alpine daylight: cool open-sky ambience, a warm directional sun, and
  // distance haze that gently merges the far ridges into the sky.
  scene.clearColor = new Color4(0.70, 0.82, 0.94, 1);
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogDensity = 0.000010;
  scene.fogColor = new Color3(0.70, 0.82, 0.94);
  scene.imageProcessingConfiguration.toneMappingEnabled = true;
  scene.imageProcessingConfiguration.toneMappingType = 1; // ACES
  scene.imageProcessingConfiguration.exposure = 1.02;
  scene.imageProcessingConfiguration.contrast = 1.16;

  // Procedural clear-sky atmosphere: blue zenith, bright hazy horizon,
  // a warm solar aureole and a compact sun disc. No cloud layer is rendered.
  Effect.ShadersStore.meadowsAtmosphereVertexShader = `
    precision highp float;
    attribute vec3 position;
    uniform mat4 world;
    uniform mat4 worldViewProjection;
    varying vec3 vSkyDirection;
    void main(void) {
      vSkyDirection = normalize(position);
      gl_Position = worldViewProjection * vec4(position, 1.0);
    }
  `;
  Effect.ShadersStore.meadowsAtmosphereFragmentShader = `
    precision highp float;
    varying vec3 vSkyDirection;
    uniform vec3 sunDirection;
    void main(void) {
      vec3 ray = normalize(vSkyDirection);
      float elevation = clamp(ray.y, -0.04, 1.0);
      float horizon = exp(-max(elevation, 0.0) * 8.0);
      float zenith = pow(clamp(elevation, 0.0, 1.0), 0.62);
      vec3 horizonColor = vec3(0.72, 0.82, 0.93);
      vec3 zenithColor = vec3(0.105, 0.255, 0.48);
      vec3 skyColor = mix(horizonColor, zenithColor, zenith);
      skyColor = mix(skyColor, vec3(0.53, 0.68, 0.82), horizon * 0.22);

      float sunDot = max(dot(ray, normalize(sunDirection)), 0.0);
      float sunAngle = acos(clamp(sunDot, -1.0, 1.0));
      float aureole = exp(-sunAngle * 30.0);
      float outerGlow = exp(-sunAngle * 7.5);
      float disc = 1.0 - smoothstep(0.0042, 0.0058, sunAngle);
      skyColor += vec3(0.24, 0.16, 0.075) * aureole;
      skyColor += vec3(0.055, 0.075, 0.11) * outerGlow;
      skyColor = mix(skyColor, vec3(1.0, 0.91, 0.73), disc);
      gl_FragColor = vec4(skyColor, 1.0);
    }
  `;
  const skyMaterial = new ShaderMaterial("clear-atmosphere", scene,
    { vertex: "meadowsAtmosphere", fragment: "meadowsAtmosphere" },
    { attributes: ["position"], uniforms: ["world", "worldViewProjection", "sunDirection"] });
  skyMaterial.backFaceCulling = false;
  skyMaterial.disableDepthWrite = true;
  skyMaterial.disableLighting = true;
  skyMaterial.fogEnabled = false;
  const skyDome = MeshBuilder.CreateSphere("clear-sky-dome",
    { diameter: 36000, segments: 48 }, scene);
  skyDome.material = skyMaterial;
  skyDome.isPickable = false;
  skyDome.alwaysSelectAsActiveMesh = true;
  const sunDirection = new Vector3(0.56, 0.70, -0.44).normalize();
  skyMaterial.setVector3("sunDirection", sunDirection);

  const camera = new FreeCamera("mountain-camera", new Vector3(230, 180, 620), scene);
  camera.setTarget(new Vector3(0, 25, -500));
  camera.minZ = 0.5;
  camera.maxZ = 40000;
  camera.speed = 115;
  camera.inertia = 0.72;
  camera.angularSensibility = 3600;
  camera.keysUp = [87, 38];
  camera.keysDown = [83, 40];
  camera.keysLeft = [65, 37];
  camera.keysRight = [68, 39];
  camera.attachControl(canvas, true);

  const sky = new HemisphericLight("sky-fill", new Vector3(0, 1, 0), scene);
  sky.intensity = 0.78;
  sky.diffuse = new Color3(0.76, 0.85, 1.0);
  sky.specular = new Color3(0.42, 0.52, 0.68);
  sky.groundColor = new Color3(0.39, 0.43, 0.49);

  // Low winter sun from the south-west gives ridges readable shape without
  // relying on expensive real-time shadow maps.
  const sun = new DirectionalLight("sun", new Vector3(-0.56, -0.70, 0.44), scene);
  sun.position = new Vector3(900, 1250, -700);
  sun.intensity = 1.48;
  sun.diffuse = new Color3(1.0, 0.91, 0.78);
  sun.specular = new Color3(1.0, 0.94, 0.84);
  // Disable real-time shadows in this terrain performance prototype.
  // The terrain and tree batches are large; shadow maps were adding a costly
  // extra render pass without contributing enough to justify the frame cost.

  const snow = new PBRMaterial("snow-pbr", scene);
  snow.albedoColor = new Color3(0.985, 0.99, 1.0);
  snow.roughness = 0.88;
  snow.metallic = 0;
  snow.specularIntensity = 0.32;
  snow.backFaceCulling = true;

  const rock = new PBRMaterial("rock-pbr", scene);
  rock.albedoColor = new Color3(0.38, 0.42, 0.48);
  rock.roughness = 0.94;
  rock.metallic = 0;

  const terrain = new BabylonTerrain(scene, snow);
  const base = (import.meta.env.BASE_URL || "./") + "data/";
  const bases = [base, CONFIG.dataUrl].filter(Boolean);
  statusEl.textContent = "Loading baked terrain and vegetation packs…";
  await autoLoad([
    { name: "terrain", store: bakedStore, file: "meadows-terrain-pack.bin.gz", bases },
    { name: "trees", store: treeStore, file: "meadows-trees-pack.bin.gz", bases }
  ], message => { statusEl.textContent = message; });

  terrain.update(camera.position.x, camera.position.z, true);

  // Simple 3D tree batches keep the test scene representative without importing Three.js models.
  const treeMaterials = [];
  const makeThinTreePart = (name, material, topDiameter, bottomDiameter) => {
    const mesh = MeshBuilder.CreateCylinder(name, {
      height: 1, diameterTop: topDiameter, diameterBottom: bottomDiameter, tessellation: 8
    }, scene);
    mesh.material = material;
    mesh.isPickable = false;
    treeMaterials.push(mesh);
    // Tree batches do not cast individual shadows: thousands of shadow casters
    // were a major GPU cost in the terrain prototype.
    return mesh;
  };
  const bark = new PBRMaterial("bark-pbr", scene);
  bark.albedoColor = new Color3(0.18, 0.12, 0.075);
  bark.roughness = 1;
  const needles = new PBRMaterial("needles-pbr", scene);
  needles.albedoColor = new Color3(0.035, 0.16, 0.085);
  needles.roughness = 0.98;
  const trunkMesh = makeThinTreePart("tree-trunks", bark, 0.08, 0.16);
  const lowMesh = makeThinTreePart("tree-canopy-low", needles, 0, 1);
  const midMesh = makeThinTreePart("tree-canopy-mid", needles, 0, 1);
  const topMesh = makeThinTreePart("tree-canopy-top", needles, 0, 1);
  const treeParts = { trunk: [], low: [], mid: [], top: [] };
  let treesVisible = false;
  const treeRefresh = () => {
    for (const key of Object.keys(treeParts)) treeParts[key] = [];
    if (!treeStore.info.ok) return;
    const cx = camera.position.x, cz = camera.position.z, radius = 2400;
    for (const key of treeStore.chunkKeys()) {
      const parts = key.split("_").map(Number), ci = parts[0], cj = parts[1];
      const minX = ci * 256, minZ = cj * 256;
      if (Math.hypot(minX + 128 - cx, minZ + 128 - cz) > radius + 180) continue;
      const data = treeStore.getChunk(ci, cj);
      if (!data) continue;
      for (let i = 0; i < data.length; i += 3) {
        const x = minX + data[i] / 10, z = minZ + data[i + 1] / 10;
        if (Math.hypot(x - cx, z - cz) > radius) continue;
        const y = terrain.getHeight(x, z);
        if (y === undefined) continue;
        const crown = Math.max(1.2, data[i + 2] / 10), height = Math.max(6, Math.min(24, crown * 3.5));
        const angle = (Math.imul(i + ci * 31 + cj * 17, 2654435761) >>> 0) / 4294967296 * Math.PI * 2;
        const makeMatrix = (sx, sy, sz, py) => {
          const m = Matrix.Compose(new Vector3(sx, sy, sz),
            Quaternion.RotationAxis(Axis.Y, angle),
            new Vector3(x, y + py, z));
          return Array.from(m.m);
        };
        treeParts.trunk.push(...makeMatrix(crown * 0.075, height * 0.42, crown * 0.075, height * 0.21));
        treeParts.low.push(...makeMatrix(crown * 1.15, height * 0.56, crown * 1.15, height * 0.48));
        treeParts.mid.push(...makeMatrix(crown * 0.88, height * 0.48, crown * 0.88, height * 0.68));
        treeParts.top.push(...makeMatrix(crown * 0.62, height * 0.40, crown * 0.62, height * 0.83));
      }
    }
    const upload = (mesh, values) => {
      if (mesh.thinInstanceCount) mesh.thinInstanceSetBuffer("matrix", null, 16);
      if (!values.length) { mesh.thinInstanceCount = 0; return; }
      mesh.thinInstanceSetBuffer("matrix", new Float32Array(values), 16, true);
      mesh.thinInstanceRefreshBoundingInfo(true);
    };
    upload(trunkMesh, treeParts.trunk);
    upload(lowMesh, treeParts.low);
    upload(midMesh, treeParts.mid);
    upload(topMesh, treeParts.top);
    treesVisible = treeParts.trunk.length > 0;
  };
  // The first pass can happen before terrain tiles arrive, in which case getHeight()
  // rejects every tree. The render loop retries once terrain is actually available.
  if (treeStore.info.ok && terrain.tiles.size > 0) treeRefresh();
  else statusEl.textContent += " Tree pack unavailable; terrain will still render.";

  let lastTreeRefresh = 0;
  let lastTreeCenter = { x: Infinity, z: Infinity };
  // Do not rebuild the full tree instance buffers while the camera is travelling.
  // Track movement every frame and refresh only after the camera has settled.
  let lastCameraMove = performance.now();
  let lastCameraPosition = camera.position.clone();
  let lastTerrainUpdate = 0;
  let fpsTimer = performance.now();
  let frames = 0;
  let fps = 0;
  let lastHud = 0;
  let hasReportedReady = false;
  let fast = false, slow = false;
  window.addEventListener("keydown", event => {
    if (event.code === "ShiftLeft" || event.code === "ShiftRight") fast = true;
    if (event.code === "ControlLeft" || event.code === "ControlRight") slow = true;
  });
  window.addEventListener("keyup", event => {
    if (event.code === "ShiftLeft" || event.code === "ShiftRight") fast = false;
    if (event.code === "ControlLeft" || event.code === "ControlRight") slow = false;
  });
  window.addEventListener("blur", () => { fast = false; slow = false; });
  window.addEventListener("resize", () => engine.resize());

  statusEl.textContent = "Renderer: " + result.label + " · terrain streaming";
  engine.runRenderLoop(() => {
    const now = performance.now();
    skyDome.position.copyFrom(camera.position);
    const moved = Vector3.DistanceSquared(camera.position, lastCameraPosition) > 4;
    if (moved) {
      lastCameraMove = now;
      lastCameraPosition.copyFrom(camera.position);
    }
    if (now - lastTerrainUpdate > 300) {
      terrain.update(camera.position.x, camera.position.z);
      lastTerrainUpdate = now;
    }
    if (treeStore.info.ok && terrain.tiles.size > 0 && !treesVisible &&
        now - lastTreeRefresh > 1000 && now - lastCameraMove > 500) {
      treeRefresh();
      lastTreeCenter = { x: camera.position.x, z: camera.position.z };
      lastTreeRefresh = now;
    }
    if (now - lastCameraMove > 1400 && now - lastTreeRefresh > 2500 &&
        Math.hypot(camera.position.x - lastTreeCenter.x, camera.position.z - lastTreeCenter.z) > 450) {
      treeRefresh();
      lastTreeCenter = { x: camera.position.x, z: camera.position.z };
      lastTreeRefresh = now;
    }
    camera.speed = slow ? 38 : fast ? 260 : 115;
    scene.render();
    if (!hasReportedReady) {
      hasReportedReady = true;
      window.dispatchEvent(new CustomEvent("meadows:ready"));
    }
    frames++;
    if (now - fpsTimer >= 1000) {
      fps = Math.round(frames * 1000 / (now - fpsTimer));
      fpsTimer = now;
      frames = 0;
    }
    if (now - lastHud > 350) {
      statsEl.textContent = fps + " FPS · " + terrain.stats() + " · trees " + treeStore.info.trees;
      lastHud = now;
    }
  });
}

start().catch(error => {
  console.error("Babylon prototype failed:", error);
  const message = error && error.message ? error.message : String(error);
  statusEl.textContent = "Renderer startup failed: " + message;
  window.dispatchEvent(new CustomEvent("meadows:error", { detail: message }));
});
