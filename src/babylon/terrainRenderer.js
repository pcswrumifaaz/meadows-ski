import { BabylonTerrain } from "./TerrainView.js";

export function createTerrainRenderer(scene, materials) {
  return new BabylonTerrain(scene, materials.snow);
}
