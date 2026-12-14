
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { Terrain } from './terrain/Terrain.js';
import { importPack } from './terrain/BakedStore.js';
import { importPack as importTrees } from './vegetation/TreeStore.js';
import { TreeField } from './vegetation/TreeField.js';
import { LiftSystem } from './lifts/LiftSystem.js';
import { RunOverlay } from './lifts/RunOverlay.js';
import { fetchOsm } from './lifts/osmData.js';
import { Weather } from './weather/Weather.js';
import { CONFIG } from './core/config.js';
import { autoLoad } from './core/autoload.js';

import * as bakedStore from './terrain/BakedStore.js';
import * as treeStore from './vegetation/TreeStore.js';

// --------------------------------------------------
// SCENE
// --------------------------------------------------

const scene = new THREE.Scene();

scene.background = new THREE.Color(0xaec6dc);
scene.fog = new THREE.Fog(0xaec6dc, 6000, 22000);

const camera = new THREE.PerspectiveCamera(
  60,
  innerWidth / innerHeight,
  0.5,
  40000
);

camera.position.set(250, 300, 350);

// --------------------------------------------------
// RENDERER
// --------------------------------------------------

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance'
});

renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);

// Real shadow mapping
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

document.body.appendChild(renderer.domElement);

// --------------------------------------------------
// REAL SUNLIGHT AND SKY ILLUMINATION
// --------------------------------------------------

// Sky illumination
const hemi = new THREE.HemisphereLight(
  0xdcecff,
  0x65705e,
  1.1
);

scene.add(hemi);

// Directional sunlight
const sun = new THREE.DirectionalLight(
  0xfff3df,
  3.0
);

const sunOffset = new THREE.Vector3(600, 900, 400);

sun.position.copy(sunOffset);
sun.target.position.set(0, 0, 0);

sun.castShadow = true;

// Shadow resolution
sun.shadow.mapSize.set(2048, 2048);

// Shadow coverage
const shadowCamera = sun.shadow.camera;

shadowCamera.left = -2200;
shadowCamera.right = 2200;
shadowCamera.top = 2200;
shadowCamera.bottom = -2200;

shadowCamera.near = 1;
shadowCamera.far = 6000;

sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.025;
sun.shadow.radius = 3;

scene.add(sun);
scene.add(sun.target);

// --------------------------------------------------
// CONTROLS
// --------------------------------------------------

const controls = new OrbitControls(camera, renderer.domElement);

controls.maxPolarAngle = Math.PI * 0.49;

// --------------------------------------------------
// WORLD SYSTEMS
// --------------------------------------------------

const terrain = new Terrain(scene);
const trees = new TreeField(scene, terrain, camera);
const lifts = new LiftSystem(scene, terrain);
const runs = new RunOverlay(scene, terrain);

// --------------------------------------------------
// WEATHER
// --------------------------------------------------

const seedParam = new URLSearchParams(location.search).get('seed');

const weather = new Weather({
  scene,
  renderer,
  camera,
  terrain,
  sun,
  hemi,
  seed: seedParam ? +seedParam : undefined
});

const setOsm = d => {
  lifts.setData(d);
  runs.setData(d);
};

// --------------------------------------------------
// INITIAL CAMERA PLACEMENT
// --------------------------------------------------

let placed = false;

terrain.onTileLoaded = () => {
  if (placed) return;

  const h = terrain.getHeight(0, 0);
  if (h === undefined) return;

  placed = true;

  controls.target.set(0, h, 0);
  camera.position.set(250, h + 200, 350);
};

// --------------------------------------------------
// HUD
// --------------------------------------------------

const hud = document.getElementById('hud');

let msg = '';

navigator.storage?.persist?.();

// --------------------------------------------------
// IMPORT TERRAIN / TREE PACKS
// --------------------------------------------------

addEventListener('dragover', e => e.preventDefault());

addEventListener('drop', async e => {
  e.preventDefault();

  const f = e.dataTransfer.files[0];
  if (!f) return;

  if (f.name.includes('osm')) {
    try {
      setOsm(JSON.parse(await f.text()));
      msg = 'Lifts and runs loaded.';
    } catch (err) {
      msg = 'Import failed: ' + err.message;
    }
    return;
  }

  msg = 'Importing terrain pack...';

  try {
    msg = f.name.includes('trees')
      ? `Imported ${await importTrees(f)} tree chunks. Reload the page.`
      : `Imported ${await importPack(f)} baked tiles. Reload the page.`;
  } catch (err) {
    msg = 'Import failed: ' + err.message;
  }
});

// --------------------------------------------------
// UPDATE
// --------------------------------------------------

const tick = () => {
  terrain.update(controls.target.x, controls.target.z);

  trees.update();
  lifts.update();
  runs.update();

  // Keep the sunlight and shadow coverage centered
  // around the currently streamed terrain area.
  sun.target.position.copy(controls.target);

  sun.position
    .copy(controls.target)
    .add(sunOffset);

  hud.textContent =
    'Meadows Ski | ' +
    (msg ? msg + ' | ' : '') +
    terrain.stats() + ' | ' +
    trees.stats() + ' | ' +
    lifts.stats() + ' | ' +
    runs.stats();
};

// --------------------------------------------------
// LOAD WORLD DATA
// --------------------------------------------------

const bases = [
  import.meta.env.BASE_URL + 'data/',
  CONFIG.dataUrl
].filter(Boolean);

autoLoad(
  [
    {
      name: 'terrain',
      store: bakedStore,
      file: 'meadows-terrain-pack.bin.gz',
      bases
    },
    {
      name: 'trees',
      store: treeStore,
      file: 'meadows-trees-pack.bin.gz',
      bases
    }
  ],
  s => {
    msg = s;
    hud.textContent = 'Meadows Ski | ' + s;
  }
).finally(() => {
  setTimeout(() => {
    if (/loaded|no pack/.test(msg)) msg = '';
  }, 6000);

  setInterval(tick, 250);

  fetchOsm(bases).then(d => d && setOsm(d));
});

// --------------------------------------------------
// RESIZE
// --------------------------------------------------

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();

  renderer.setSize(innerWidth, innerHeight);

  weather.resize();
});

// --------------------------------------------------
// ANIMATION
// --------------------------------------------------

const clock = new THREE.Clock();

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);

  lifts.animate(dt);

  weather.update(dt);

  controls.update();

  weather.render();
});
