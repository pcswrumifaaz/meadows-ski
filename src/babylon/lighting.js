import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";

export function createLighting(scene) {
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
}

export function createTerrainMaterials(scene) {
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
  return { snow, rock };
}
