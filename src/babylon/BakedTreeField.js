import "@babylonjs/loaders/glTF";
import { SceneLoader } from "@babylonjs/core/Loading/sceneLoader";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Axis } from "@babylonjs/core/Maths/math.axis";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import * as defaultStore from "../vegetation/TreeStore.js";
import { CHUNK_M as CH } from "../vegetation/treeFormat.js";
import { CONFIG } from "../core/config.js";

const LOD_FILES = [
  "assets/meadows_trees_lod0.glb",
  "assets/meadows_trees_lod1.glb",
  "assets/meadows_trees_lod2.glb",
  "assets/meadows_trees_lod3.glb"
];
// Same distance thresholds, chunking, nearest-first streaming and LOD hysteresis as Three.js.
const LOD_BOUNDS = [120, 300, 650];
const BATCH_CHUNKS = 1, BATCH_M = CH * BATCH_CHUNKS;
const CLUSTERS_PER_UPDATE = 2, ELEV0 = CONFIG.origin.elevM;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash = (x, z, s) => {
  const v = Math.sin(x * 12.9898 + z * 78.233 + s * 37.719) * 43758.5453;
  return v - Math.floor(v);
};
function treeSize(radius, elevM) {
  const ef = clamp(1 - (elevM - 1850) / 700, 0.45, 1);
  return {
    height: Math.min(15.24, clamp(8.5 * radius, 2.5, 48) * ef),
    radius: clamp(1.3 * radius, 0.7, 7) * (0.6 + 0.4 * ef)
  };
}

export class TreeField {
  constructor(scene, terrain, camera, store = defaultStore, { base = "./" } = {}) {
    this.scene = scene;
    this.terrain = terrain;
    this.camera = camera;
    this.store = store;
    this.base = base;
    this.lods = [];
    this.clusters = new Map();
    this.loaded = false;
    this.loading = false;
    this.message = "Waiting for baked tree pack…";
    this.builtTrees = 0;
    this.rebuilt = 0;
    this.lastUpdate = 0;
    this.lastLodCounts = [0, 0, 0, 0];
    this.pending = [];
    this.activeBatch = null;
    this.lastQueueRefresh = 0;
    this.lastLodScan = 0;
  }

  async _loadModels() {
    for (let level = 0; level < LOD_FILES.length; level++) {
      const imported = await SceneLoader.ImportMeshAsync(null, this.base, LOD_FILES[level], this.scene);
      const meshes = imported.meshes.filter(mesh => mesh.getTotalVertices?.() > 0);
      if (!meshes.length) throw new Error("No renderable tree mesh in " + LOD_FILES[level]);
      const tree = meshes.length === 1
        ? meshes[0]
        : Mesh.MergeMeshes(meshes, true, true, undefined, false, true);
      if (!tree || !tree.getTotalVertices?.()) throw new Error("Could not combine tree parts in " + LOD_FILES[level]);
      tree.name = "baked-tree-lod-" + level;
      tree.isPickable = false;
      tree.position.set(0, 0, 0);
      tree.rotationQuaternion = Quaternion.Identity();
      tree.scaling.set(1, 1, 1);
      tree.thinInstanceCount = 0;
      tree.setEnabled(false);
      this.lods.push(tree);
    }
  }

  async load() {
    if (this.loading || this.loaded) return;
    this.loading = true;
    try {
      await this.store.ready();
      if (!this.store.info.ok) {
        throw new Error("Baked tree pack unavailable: " + this.store.info.status);
      }
      await this._loadModels();
      this._indexStore();
      this.loaded = true;
      this.message = "Baked forest indexed · " + this.store.info.trees.toLocaleString() + " trees";
      return this.message;
    } catch (error) {
      this.message = "Tree loading failed: " + (error?.message || String(error));
      throw error;
    } finally {
      this.loading = false;
    }
  }

  _indexStore() {
    for (const key of this.store.chunkKeys()) {
      const [ci, cj] = key.split("_").map(Number);
      if (!Number.isFinite(ci) || !Number.isFinite(cj)) continue;
      const id = ci + "_" + cj;
      this.clusters.set(id, {
        ci, cj, key, mesh: null, lod: -1, n: 0, level: 99, empty: false, build: null
      });
    }
  }

  _distance(batch, cam) {
    const x0 = batch.ci * CH, z0 = batch.cj * CH;
    const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + CH));
    const dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + CH));
    return Math.hypot(dx, dz);
  }

  _lodFor(distance, current) {
    let lod = distance < LOD_BOUNDS[0] ? 0 :
      distance < LOD_BOUNDS[1] ? 1 :
      distance < LOD_BOUNDS[2] ? 2 : 3;
    if (current >= 0 && lod !== current) {
      const boundary = LOD_BOUNDS[Math.min(lod, current)];
      if (Number.isFinite(boundary) && Math.abs(distance - boundary) < boundary * 0.14) return current;
    }
    return lod;
  }

  _matrix(x, z, radius, lod) {
    const source = this.lods[0]; // All LODs share one transform; only the source geometry changes.
    const y = this.terrain.getHeight(x, z);
    if (y === undefined) return null;
    const bounds = source.getBoundingInfo().boundingBox;
    const width = Math.max(0.001, bounds.maximum.x - bounds.minimum.x);
    const height = Math.max(0.001, bounds.maximum.y - bounds.minimum.y);
    const size = treeSize(radius, y + ELEV0);
    const variation = 0.85 + 0.25 * hash(x, z, 2);
    const sx = (2 * size.radius * variation) / width;
    const sy = (size.height * variation) / height;
    const sz = sx;
    const rotation = Quaternion.RotationAxis(Axis.Y, hash(x, z, 1) * Math.PI * 2);
    return Matrix.Compose(
      new Vector3(sx, sy, sz),
      rotation,
      new Vector3(x, y - bounds.minimum.y * sy, z)
    );
  }

  _applyLod(mesh, lod, batch) {
    const source = this.lods[lod];
    if (!source) return;
    if (source.geometry) source.geometry.applyToMesh(mesh);
    mesh.material = source.material;
    const min = new Vector3(batch.ci * CH - 12, -100, batch.cj * CH - 12);
    const max = new Vector3((batch.ci + 1) * CH + 12, 250, (batch.cj + 1) * CH + 12);
    mesh.setBoundingInfo(new BoundingInfo(min, max));
  }

  _beginBatch(batch, wantedLod) {
    const data = this.store.getChunk(batch.ci, batch.cj);
    if (!data?.length) { batch.empty = true; return true; }
    const level = this.terrain.levelAt((batch.ci + 0.5) * CH, (batch.cj + 0.5) * CH);
    if (level === undefined) return false;
    batch.build = {
      data, level, lod: wantedLod, cursor: 0, count: 0,
      matrices: new Float32Array((data.length / 3) * 16)
    };
    return true;
  }

  _finishBatch(batch) {
    const build = batch.build;
    if (!build) return;
    if (!build.count) {
      batch.empty = true;
      batch.n = 0;
      batch.build = null;
      return;
    }
    const source = this.lods[0];
    const mesh = source.clone("forest-chunk-" + batch.key, null, true);
    if (!mesh) { batch.build = null; return; }
    mesh.setEnabled(true);
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = false;
    mesh.position.set(0, 0, 0);
    mesh.rotationQuaternion = Quaternion.Identity();
    mesh.scaling.set(1, 1, 1);
    this._applyLod(mesh, build.lod, batch);
    mesh.thinInstanceSetBuffer("matrix", build.matrices.subarray(0, build.count * 16), 16, true);
    if (batch.mesh) batch.mesh.dispose(false, false);
    batch.mesh = mesh;
    batch.n = build.count;
    batch.level = build.level;
    batch.lod = build.lod;
    batch.empty = false;
    batch.build = null;
    this.builtTrees += build.count;
    this.rebuilt++;
  }

  _refreshQueue(cam) {
    const pending = [];
    for (const batch of this.clusters.values()) {
      if (batch.mesh || batch.empty || batch.build) continue;
      if (this.terrain.levelAt((batch.ci + 0.5) * CH, (batch.cj + 0.5) * CH) === undefined) continue;
      pending.push({ batch, distance: this._distance(batch, cam) });
    }
    pending.sort((a, b) => a.distance - b.distance);
    this.pending = pending;
    this.queueCamera = cam.clone();
    this.lastQueueRefresh = performance.now();
  }

  update(now = performance.now()) {
    if (!this.loaded) return;
    // Camera position is read-only. Queue ranking is refreshed infrequently so
    // forest streaming never performs a full sort every render frame.
    if (!this.lastQueueRefresh || now - this.lastQueueRefresh > 400) {
      this._refreshQueue(this.camera.position);
    }

    // Start at most one nearest chunk at a time.
    if (!this.activeBatch) {
      while (this.pending?.length) {
        const next = this.pending.shift();
        if (!next.batch.mesh && !next.batch.empty &&
            this._beginBatch(next.batch, this._lodFor(next.distance, -1))) {
          this.activeBatch = next.batch;
          break;
        }
      }
    }

    // Hard CPU budget: do a small slice, yield back to the render loop,
    // and resume next frame. Never move or write to the camera.
    const build = this.activeBatch?.build;
    if (build) {
      const deadline = performance.now() + 1.25;
      const maxTreesPerSlice = 160;
      let processed = 0;
      while (build.cursor < build.data.length && processed < maxTreesPerSlice && performance.now() < deadline) {
        const i = build.cursor;
        const x = this.activeBatch.ci * CH + build.data[i] / 10;
        const z = this.activeBatch.cj * CH + build.data[i + 1] / 10;
        const transform = this._matrix(x, z, build.data[i + 2] / 10, build.lod);
        if (transform) {
          transform.copyToArray(build.matrices, build.count * 16);
          build.count++;
        }
        build.cursor += 3;
        processed++;
      }
      if (build.cursor >= build.data.length) {
        this._finishBatch(this.activeBatch);
        this.activeBatch = null;
      }
    }

    // LOD changes only swap geometry/material on existing thin instances.
    // A modest scan cadence avoids doing work proportional to all chunks each frame.
    if (!this.lastLodScan || now - this.lastLodScan > 250) {
      this.lastLodScan = now;
      const cam = this.camera.position.clone();
      for (const batch of this.clusters.values()) {
        if (!batch.mesh) continue;
        const distance = this._distance(batch, cam);
        const lod = this._lodFor(distance, batch.lod);
        if (lod !== batch.lod) {
          this._applyLod(batch.mesh, lod, batch);
          batch.lod = lod;
        }
      }
    }
  }

  stats() {
    if (!this.loaded) return this.message;
    let trees = 0, visible = 0, lod0 = 0, lod1 = 0, lod2 = 0, lod3 = 0;
    for (const batch of this.clusters.values()) {
      if (!batch.mesh) continue;
      trees += batch.n; visible++;
      if (batch.lod === 0) lod0++;
      else if (batch.lod === 1) lod1++;
      else if (batch.lod === 2) lod2++;
      else lod3++;
    }
    return trees.toLocaleString() + "/" + this.store.info.trees.toLocaleString() +
      " trees · " + visible + "/" + this.clusters.size + " chunks · LOD " +
      lod0 + "/" + lod1 + "/" + lod2 + "/" + lod3;
  }
}
