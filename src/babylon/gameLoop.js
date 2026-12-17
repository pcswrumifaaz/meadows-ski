import { Vector3 } from "@babylonjs/core/Maths/math.vector";

export function startGameLoop({ engine, scene, camera, skyDome, terrain, treeField, statusEl, statsEl, rendererLabel, debugHud }) {
  let lastCameraMove = performance.now();
  let lastCameraPosition = camera.position.clone();
  let lastTerrainUpdate = 0;
  let fpsTimer = performance.now();
  let frames = 0;
  let fps = 0;
  let lastHud = 0;
  let hasReportedReady = false;
  let fast = false, slow = false;
  const keysDown = new Set();
  let pointerDx = 0, pointerDy = 0, wheelDelta = 0;
  let pointerActive = false;
  let previousSample = {
    position: camera.position.clone(),
    rotation: camera.rotation.clone(),
    time: performance.now(),
    speed: 0
  };
  const telemetry = {
    positionDelta: [0, 0, 0],
    rotationDelta: [0, 0, 0],
    measuredSpeed: 0,
    acceleration: 0,
    input: { keys: [], pointerActive: false, pointerDelta: [0, 0], wheelDelta: 0 },
    stationaryMotionFrames: 0,
    recentSamples: [],
    cameraSettings: {
      inertia: camera.inertia,
      angularSensibility: camera.angularSensibility,
      speed: camera.speed,
      minZ: camera.minZ,
      mode: camera.mode
    }
  };
  window.addEventListener("keydown", event => {
    keysDown.add(event.code);
    if (event.code === "ShiftLeft" || event.code === "ShiftRight") fast = true;
    if (event.code === "ControlLeft" || event.code === "ControlRight") slow = true;
  });
  window.addEventListener("keyup", event => {
    keysDown.delete(event.code);
    if (event.code === "ShiftLeft" || event.code === "ShiftRight") fast = false;
    if (event.code === "ControlLeft" || event.code === "ControlRight") slow = false;
  });
  window.addEventListener("blur", () => { fast = false; slow = false; keysDown.clear(); pointerActive = false; });
  window.addEventListener("resize", () => engine.resize());
  canvasInputListeners();

  function canvasInputListeners() {
    const canvas = engine.getRenderingCanvas?.();
    if (!canvas) return;
    canvas.addEventListener("pointerdown", () => { pointerActive = true; });
    window.addEventListener("pointerup", () => { pointerActive = false; });
    canvas.addEventListener("pointermove", event => {
      if (event.buttons || event.pointerType === "touch") {
        pointerDx += event.movementX || 0;
        pointerDy += event.movementY || 0;
      }
    });
    canvas.addEventListener("wheel", event => { wheelDelta += event.deltaY || 0; }, { passive: true });
  }

  function sampleCamera(now) {
    const p = camera.position, r = camera.rotation;
    const dt = Math.max(0.001, (now - previousSample.time) / 1000);
    const dx = p.x - previousSample.position.x;
    const dy = p.y - previousSample.position.y;
    const dz = p.z - previousSample.position.z;
    const rx = r.x - previousSample.rotation.x;
    const ry = r.y - previousSample.rotation.y;
    const rz = r.z - previousSample.rotation.z;
    const distance = Math.hypot(dx, dy, dz);
    const measuredSpeed = distance / dt;
    const acceleration = (measuredSpeed - previousSample.speed) / dt;
    const activeInput = keysDown.size > 0 || pointerActive || Math.abs(pointerDx) + Math.abs(pointerDy) > 0;
    const rotationChanged = Math.abs(rx) + Math.abs(ry) + Math.abs(rz) > 0.00015;
    const positionChanged = distance > 0.002;
    if (!activeInput && (rotationChanged || positionChanged)) telemetry.stationaryMotionFrames++;
    telemetry.positionDelta = [dx, dy, dz].map(v => Number(v.toFixed(5)));
    telemetry.rotationDelta = [rx, ry, rz].map(v => Number(v.toFixed(6)));
    telemetry.measuredSpeed = Number(measuredSpeed.toFixed(2));
    telemetry.acceleration = Number(acceleration.toFixed(2));
    telemetry.input = {
      keys: [...keysDown],
      pointerActive,
      pointerDelta: [pointerDx, pointerDy],
      wheelDelta
    };
    telemetry.cameraSettings = {
      inertia: camera.inertia,
      angularSensibility: camera.angularSensibility,
      speed: camera.speed,
      minZ: camera.minZ,
      mode: camera.mode,
      cameraDirection: camera.cameraDirection ? [camera.cameraDirection.x, camera.cameraDirection.y, camera.cameraDirection.z].map(v => Number(v.toFixed(4))) : null,
      cameraRotation: camera.cameraRotation ? [camera.cameraRotation.x, camera.cameraRotation.y].map(v => Number(v.toFixed(5))) : null
    };
    telemetry.recentSamples.push({
      t: Math.round(now),
      frameMs: Number((now - previousSample.time).toFixed(1)),
      positionDelta: telemetry.positionDelta,
      rotationDelta: telemetry.rotationDelta,
      speed: telemetry.measuredSpeed,
      acceleration: telemetry.acceleration,
      input: activeInput
    });
    if (telemetry.recentSamples.length > 12) telemetry.recentSamples.shift();
    previousSample.position.copyFrom(p);
    previousSample.rotation.copyFrom(r);
    previousSample.time = now;
    previousSample.speed = measuredSpeed;
    pointerDx = 0; pointerDy = 0; wheelDelta = 0;
    debugHud?.setCameraTelemetry(telemetry);
  }

  statusEl.textContent = "Renderer: " + rendererLabel + " · terrain streaming";
  engine.runRenderLoop(() => {
    const now = performance.now();
    debugHud?.sampleFrame(now);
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
    treeField.update(now, lastCameraMove);
    camera.speed = slow ? 38 : fast ? 260 : 115;
    scene.render();
    sampleCamera(performance.now());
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
      statsEl.textContent = fps + " FPS · " + terrain.stats() + " · " + treeField.stats();
      debugHud?.update(fps);
      lastHud = now;
    }
  });
}
