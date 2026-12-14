
import * as THREE from 'three';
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
  60, innerWidth / innerHeight, 0.5, 40000
);

camera.position.set(250, 300, 350);
camera.rotation.order = 'YXZ';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = false;
document.body.appendChild(renderer.domElement);

// --------------------------------------------------
// LIGHTING
// --------------------------------------------------

const hemi = new THREE.HemisphereLight(
  0xdfefff, 0x8a9aa8, 1.1
);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(600, 900, 400);
sun.castShadow = false;
scene.add(sun);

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
// FREE-FLY CAMERA CONTROLLER
// --------------------------------------------------

const keys = Object.create(null);

let yaw = Math.atan2(250, 350);
let pitch = -0.42;

const velocity = new THREE.Vector3();
const desiredVelocity = new THREE.Vector3();

const moveDirection = new THREE.Vector3();
const forward = new THREE.Vector3();
const right = new THREE.Vector3();

const NORMAL_SPEED = 280;
const SPRINT_SPEED = 850;
const ACCELERATION = 7;
const LOOK_SENSITIVITY = 0.004;

camera.rotation.set(pitch, yaw, 0);

addEventListener('keydown', e => {
  keys[e.code] = true;

  if ([
    'KeyW', 'KeyA', 'KeyS', 'KeyD',
    'KeyQ', 'KeyE', 'Space'
  ].includes(e.code)) {
    e.preventDefault();
  }
});

addEventListener('keyup', e => {
  keys[e.code] = false;
});

addEventListener('blur', () => {
  for (const key in keys) keys[key] = false;
});

// Mouse drag to look around
let dragging = false;
let lastX = 0;
let lastY = 0;

renderer.domElement.style.touchAction = 'none';

renderer.domElement.addEventListener('pointerdown', e => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  renderer.domElement.setPointerCapture(e.pointerId);
});

renderer.domElement.addEventListener('pointermove', e => {
  if (!dragging) return;

  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;

  lastX = e.clientX;
  lastY = e.clientY;

  yaw -= dx * LOOK_SENSITIVITY;
  pitch -= dy * LOOK_SENSITIVITY;

  pitch = THREE.MathUtils.clamp(
    pitch, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01
  );
});

renderer.domElement.addEventListener('pointerup', () => {
  dragging = false;
});

renderer.domElement.addEventListener('pointercancel', () => {
  dragging = false;
});

function updateMovement(dt) {
  camera.rotation.set(pitch, yaw, 0);

  // Horizontal forward and right directions
  forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
  right.set(Math.cos(yaw), 0, -Math.sin(yaw));

  moveDirection.set(0, 0, 0);

  if (keys.KeyW) moveDirection.add(forward);
  if (keys.KeyS) moveDirection.sub(forward);
  if (keys.KeyD) moveDirection.add(right);
  if (keys.KeyA) moveDirection.sub(right);

  if (moveDirection.lengthSq() > 0) {
    moveDirection.normalize();
  }

  const speed = keys.ShiftLeft || keys.ShiftRight
    ? SPRINT_SPEED
    : NORMAL_SPEED;

  desiredVelocity.copy(moveDirection).multiplyScalar(speed);

  // Vertical movement
  if (keys.KeyE) desiredVelocity.y += speed;
  if (keys.KeyQ) desiredVelocity.y -= speed;

  // Smooth acceleration and deceleration
  const blend = 1 - Math.exp(-ACCELERATION * dt);
  velocity.lerp(desiredVelocity, blend);

  camera.position.addScaledVector(velocity, dt);
}

// --------------------------------------------------
// INITIAL TERRAIN POSITION
// --------------------------------------------------

let placed = false;

terrain.onTileLoaded = () => {
  if (placed) return;

  const h = terrain.getHeight(0, 0);
  if (h === undefined) return;

  placed = true;

  camera.position.set(250, h + 200, 350);
};

// --------------------------------------------------
// HUD AND IMPORTS
// --------------------------------------------------

const hud = document.getElementById('hud');
let msg = '';

navigator.storage?.persist?.();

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
// WORLD UPDATES
// --------------------------------------------------

const tick = () => {
  terrain.update(camera.position.x, camera.position.z);

  trees.update();
  lifts.update();
  runs.update();

  hud.textContent =
    'Meadows Ski | WASD Move | Mouse Look | Q/E Altitude | Shift Sprint | ' +
    (msg ? msg + ' | ' : '') +
    terrain.stats() + ' | ' +
    trees.stats() + ' | ' +
    lifts.stats() + ' | ' +
    runs.stats();
};

// --------------------------------------------------
// DATA LOADING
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
  const dt = Math.min(clock.getDelta(), 0.05);

  updateMovement(dt);

  lifts.animate(dt);
  weather.update(dt);
  weather.render();
});
