import { Scene } from "@babylonjs/core/scene";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

export function createWorldScene(engine) {
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0.68, 0.79, 0.89, 1);
  scene.ambientColor = new Color3(0.85, 0.88, 0.92);
  scene.skipPointerMovePicking = true;

  const skyLight = new HemisphericLight("world-ambient", new Vector3(0, 1, 0), scene);
  skyLight.intensity = 0.9;
  skyLight.groundColor = new Color3(0.55, 0.58, 0.62);

  const sun = new DirectionalLight("world-sun", new Vector3(-0.45, -1, 0.35), scene);
  sun.intensity = 0.35;
  return scene;
}
