import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

export function createWorldCamera(scene, canvas) {
  const camera = new UniversalCamera("world-camera", new Vector3(0, 260, 520), scene);
  camera.setTarget(new Vector3(0, 0, 0));
  camera.minZ = 0.5;
  camera.maxZ = 18000;
  camera.speed = 115;
  camera.inertia = 0;
  camera.angularSensibility = 1050;
  camera.keysUp = [87, 38];
  camera.keysDown = [83, 40];
  camera.keysLeft = [65, 37];
  camera.keysRight = [68, 39];
  const normalSpeed = 115;
  window.addEventListener("keydown", event => { if (event.key === "Shift") camera.speed = normalSpeed * 2.2; });
  window.addEventListener("keyup", event => { if (event.key === "Shift") camera.speed = normalSpeed; });
  window.addEventListener("blur", () => { camera.speed = normalSpeed; });
  camera.attachControl(canvas, true);
  return camera;
}
