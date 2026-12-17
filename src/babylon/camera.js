import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

export function createCamera(scene, canvas) {
  const camera = new FreeCamera("mountain-camera", new Vector3(230, 180, 620), scene);
  camera.setTarget(new Vector3(0, 25, -500));
  camera.minZ = 0.5;
  camera.maxZ = 40000;
  camera.speed = 115;
  // Disable residual drift while diagnosing the reported idle camera movement.
  camera.inertia = 0;
  camera.angularSensibility = 3600;
  camera.keysUp = [87, 38];
  camera.keysDown = [83, 40];
  camera.keysLeft = [65, 37];
  camera.keysRight = [68, 39];
  camera.attachControl(canvas, true);
  return camera;
}
