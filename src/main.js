import * as THREE from 'three';
import { Terrain } from './terrain/Terrain.js';
import { importPack } from './terrain/BakedStore.js';
import { importPack as importTrees } from './vegetation/TreeStore.js';
import { TreeField } from './vegetation/TreeField.js';
import { SkiController } from './skiing/SkiController.js';
import { LiftSystem } from './lifts/LiftSystem.js';
import { RunOverlay } from './lifts/RunOverlay.js';
import { fetchOsm } from './lifts/osmData.js';
import { Weather } from './weather/Weather.js';
import { CONFIG } from './core/config.js';
import { autoLoad } from './core/autoload.js';
import * as bakedStore from './terrain/BakedStore.js';
import * as treeStore from './vegetation/TreeStore.js';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xaec6dc);
scene.fog = new THREE.Fog(0xaec6dc, 6000, 22000);

const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.5, 40000);
camera.position.set(250, 300, 350);

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const hemi = new THREE.HemisphereLight(0xdfefff, 0x8a9aa8, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(600, 900, 400);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -5000;
sun.shadow.camera.right = 5000;
sun.shadow.camera.top = 5000;
sun.shadow.camera.bottom = -5000;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 12000;
sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.025;
scene.add(sun);

const terrain = new Terrain(scene);
const lifts = new LiftSystem(scene, terrain);
const skier = new SkiController(scene, camera, terrain, renderer.domElement, lifts);
const trees = new TreeField(scene, terrain, camera);
const runs = new RunOverlay(scene, terrain);
const seedParam = new URLSearchParams(location.search).get('seed');   // add ?seed=7 to the address to replay the same weather
const weather = new Weather({ scene, renderer, camera, terrain, sun, hemi, seed: seedParam ? +seedParam : undefined, panel: false });   // compact HUD owns the visible weather panel
const setOsm = d => { lifts.setData(d); runs.setData(d); trees.setClearingRuns(d.runs || [], d.lifts || []); };

// Spawn the skier as soon as the first terrain tile covers the lodge area.
terrain.onTileLoaded = () => { skier.placeAtSpawn(0, 0); };

const hudEls = {
  ski: document.getElementById('hud-ski'),
  fps: document.getElementById('hud-fps'),
  weather: document.getElementById('hud-weather'),
  weatherSub: document.getElementById('hud-weather-sub'),
  status: document.getElementById('hud-status'),
  terrain: document.getElementById('hud-terrain'),
  trees: document.getElementById('hud-trees'),
  lifts: document.getElementById('hud-lifts'),
  runs: document.getElementById('hud-runs'),
  renderer: document.getElementById('hud-renderer'),
  weatherDetails: document.getElementById('hud-weather-details'),
  details: document.getElementById('hud-details'),
  detailsButton: document.getElementById('hud-details-button')
};
hudEls.detailsButton.addEventListener('click', () => {
  const open = hudEls.details.hidden;
  hudEls.details.hidden = !open;
  hudEls.detailsButton.setAttribute('aria-expanded', String(open));
  hudEls.detailsButton.textContent = open ? 'Hide details −' : 'Extra details +';
});
const liftSpeedButtons = [...document.querySelectorAll('#lift-speed [data-speed]')];
for (const button of liftSpeedButtons) {
  button.addEventListener('click', () => {
    const mode = button.dataset.speed;
    if (!lifts.setSpeedMode(mode)) return;
    for (const b of liftSpeedButtons) b.setAttribute('aria-pressed', String(b === button));
  });
}
let msg = '', fps = 0, fpsFrames = 0, fpsSince = performance.now();
navigator.storage?.persist?.(); // ask the browser not to evict baked terrain
// Drop a terrain pack file (from the bake tool's Download) onto the page to restore baked lidar.
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault(); const f = e.dataTransfer.files[0]; if (!f) return;
  if (f.name.includes('osm')) { try { setOsm(JSON.parse(await f.text())); msg = 'Lifts and runs loaded.'; } catch (err) { msg = 'Import failed: ' + err.message; } return; }
  msg = 'Importing terrain pack...';
  try { msg = f.name.includes('trees') ? `Imported ${await importTrees(f)} tree chunks. Reload the page.` : `Imported ${await importPack(f)} baked tiles. Reload the page.`; } catch (err) { msg = 'Import failed: ' + err.message; }
});
const tick = () => {
  terrain.update(skier.position.x, skier.position.z);
  trees.update();
  lifts.update();
  runs.update();

  const local = weather.local || {}, windMph = Math.round((local.wind?.speed || 0) * 2.237);
  const visibility = Number.isFinite(local.visibility)
    ? (local.visibility >= 10000 ? '10+ km' : `${Math.round(local.visibility)} m`)
    : '—';
  const phase = weather.state?.phase || 'none';
  const precipitation = phase === 'none' ? 'Dry' : phase === 'snow' ? 'Snowing' : phase[0].toUpperCase() + phase.slice(1);
  hudEls.fps.textContent = `${fps || '—'} FPS`;
  hudEls.weather.textContent = weather.stats();
  hudEls.weatherSub.textContent = `${visibility} visibility · ${windMph} mph wind · ${precipitation}`;
  hudEls.ski.textContent = skier.stats();
  hudEls.status.textContent = msg || (terrain.tiles.size ? `${terrain.tiles.size} terrain tiles loaded` : 'Loading resort data…');

  hudEls.terrain.textContent = terrain.stats();
  hudEls.trees.textContent = trees.stats();
  hudEls.lifts.textContent = lifts.stats();
  hudEls.runs.textContent = runs.stats();
  hudEls.renderer.textContent = `Volume ${Math.round(weather.pass.scale * 100)}% · DPR ${renderer.getPixelRatio().toFixed(2)} · ${fps} FPS`;
  hudEls.weatherDetails.textContent = weather.text || 'Weather details loading…';
};
// New browser or address: fetch the baked packs that ship with the site (data/ next to index.html, or CONFIG.dataUrl), then start.
const bases = [import.meta.env.BASE_URL + 'data/', CONFIG.dataUrl].filter(Boolean);
autoLoad([{ name: 'terrain', store: bakedStore, file: 'meadows-terrain-pack.bin.gz', bases }, { name: 'trees', store: treeStore, file: 'meadows-trees-pack.bin.gz', bases }],
  s => { msg = s; hudEls.status.textContent = s; })
  .finally(() => { setTimeout(() => { if (/loaded|no pack/.test(msg)) msg = ''; }, 6000); setInterval(tick, 250); fetchOsm(bases).then(d => d && setOsm(d)); });

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  weather.resize();
});
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  lifts.animate(dt); skier.update(dt); weather.update(dt); weather.render();

  // Adaptive volumetric resolution: lower GPU pixel cost under 40 FPS, recover slowly above 50.
  fpsFrames++;
  const now = performance.now(), elapsed = now - fpsSince;
  if (elapsed >= 1000) {
    fps = Math.round(fpsFrames * 1000 / elapsed);
    fpsFrames = 0; fpsSince = now;
    let scale = weather.pass.scale;
    if (fps < 38 && scale > 0.75) scale = Math.max(0.75, scale - 0.025);
    else if (fps > 48 && scale < 0.9) scale = Math.min(0.9, scale + 0.025);
    if (scale !== weather.pass.scale) { weather.pass.scale = scale; weather.pass.resize(); }
  }
});
