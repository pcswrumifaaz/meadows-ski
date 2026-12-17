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
