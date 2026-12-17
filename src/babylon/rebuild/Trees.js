import "@babylonjs/loaders/glTF";
import { SceneLoader } from "@babylonjs/core/Loading/sceneLoader";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Axis } from "@babylonjs/core/Maths/math.axis";
import { fetchOsm } from "../trees.js";

const MODEL = "assets/meadows_trees_lod2.glb";
const CHUNK = 160;
const TREE_RANGE = 2600;
const hash = (x, z, salt = 0) => {
  let n = (Math.imul(Math.floor(x * 1000), 73856093) ^
    Math.imul(Math.floor(z * 1000), 19349663) ^ Math.imul(salt + 1, 83492791)) >>> 0;
  n ^= n >>> 16; n = Math.imul(n, 0x7feb352d); n ^= n >>> 15;
  n = Math.imul(n, 0x846ca68b); n ^= n >>> 16;
  return n / 4294967296;
};

export class WorldTrees {
  constructor(scene, terrain, camera, base) {
    this.scene = scene;
    this.terrain = terrain;
    this.camera = camera;
    this.base = base;
    this.source = null;
    this.pending = [];
    this.batches = [];
    this.placed = 0;
    this.status = "Waiting for woodland data";
    this.lastBuild = 0;
    this.ready = false;
  }

  async load() {
    const [imported, osm] = await Promise.all([
      SceneLoader.ImportMeshAsync(null, this.base, MODEL, this.scene),
      fetchOsm()
    ]);
    const parts = imported.meshes.filter(mesh => mesh.getTotalVertices?.() > 0);
    if (!parts.length) throw new Error("Tree model contains no renderable mesh");
    this.source = parts.length === 1 ? parts[0] :
      Mesh.MergeMeshes(parts, true, true, undefined, false, true);
    if (!this.source) throw new Error("Could not combine tree model");
    this.source.name = "tree-model-source";
    // Normalize the imported GLB mesh before cloning it into thin-instance batches.
    // GLB node transforms otherwise get inherited by every batch and can offset
    // the forest away from the OSM coordinates.
    this.source.position.set(0, 0, 0);
    this.source.rotationQuaternion = Quaternion.Identity();
    this.source.scaling.set(1, 1, 1);
    this.source.thinInstanceCount = 0;
    this.source.isPickable = false;
    this.source.alwaysSelectAsActiveMesh = true;
    this.source.computeWorldMatrix(true);
    this.source.refreshBoundingInfo(true);
    this.source.setEnabled(false);
    this.points = osm.points;
    const chunks = new Map();
    for (const point of this.points) {
      const cx = Math.floor(point.x / CHUNK), cz = Math.floor(point.z / CHUNK);
      const key = cx + ":" + cz;
      if (!chunks.has(key)) chunks.set(key, { cx, cz, points: [] });
      chunks.get(key).points.push(point);
    }
    this.pending = [...chunks.values()];
    this.status = "OSM source: " + this.points.length.toLocaleString() + " woodland positions · placing trees on loaded terrain";
    this.ready = true;
    return this.status;
  }

  update(now) {
    if (!this.ready || now - this.lastBuild < 120 || !this.pending.length) return;
    const x = this.camera.position.x, z = this.camera.position.z;
    let best = -1, bestDistance = Infinity;
    for (let i = 0; i < this.pending.length; i++) {
      const chunk = this.pending[i];
      const dx = (chunk.cx + 0.5) * CHUNK - x;
      const dz = (chunk.cz + 0.5) * CHUNK - z;
      const distance = dx * dx + dz * dz;
      if (distance < TREE_RANGE * TREE_RANGE && distance < bestDistance) {
        best = i;
        bestDistance = distance;
      }
    }
    if (best < 0) return;
    const chunk = this.pending.splice(best, 1)[0];
    const bounds = this.source.getBoundingInfo().boundingBox;
    const modelHeight = Math.max(0.01, bounds.maximum.y - bounds.minimum.y);
    const matrices = [];
    const missing = [];
    for (const point of chunk.points) {
      const y = this.terrain.getHeight(point.x, point.z);
      if (y === undefined) {
        missing.push(point);
        continue;
      }
      const scale = point.h * (0.9 + hash(point.x, point.z, 7) * 0.2) / modelHeight;
      const rotation = Quaternion.RotationAxis(Axis.Y, hash(point.x, point.z, 13) * Math.PI * 2);
      const matrix = Matrix.Compose(new Vector3(scale, scale, scale), rotation,
        new Vector3(point.x, y - bounds.minimum.y * scale, point.z));
      matrices.push(...matrix.m);
    }
    if (matrices.length) {
      const mesh = this.source.clone("forest-" + chunk.cx + "-" + chunk.cz, null, true);
      mesh.setEnabled(true);
      mesh.isPickable = false;
      mesh.thinInstanceSetBuffer("matrix", new Float32Array(matrices), 16, true);
      // Expand the mesh bounds to include every thin instance; otherwise Babylon
      // can frustum-cull the entire forest using only the source tree's bounds.
      mesh.thinInstanceRefreshBoundingInfo(true);
      mesh.computeWorldMatrix(true);
      this.batches.push(mesh);
      this.placed += matrices.length / 16;
    }
    if (missing.length) this.pending.push({ ...chunk, points: missing });
    this.lastBuild = now;
    this.status = this.placed.toLocaleString() + " trees placed · " + this.pending.length + " woodland chunks waiting for terrain";
  }

  stats() {
    return this.ready ? this.placed.toLocaleString() + " trees placed · " + this.pending.length + " chunks waiting" : this.status;
  }
}
