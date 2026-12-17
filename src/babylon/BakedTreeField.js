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
const FT = 0.3048, LIFT_CLEARING_RADIUS = 40 * FT;
const cellKey = (x, z) => `${Math.floor(x / CH)}_${Math.floor(z / CH)}`;
function runWidth(run) {
  const d = String(run?.difficulty ?? "").toLowerCase().replace(/[ -]+/g, "_");
  const labels = `${run?.name ?? ""} ${run?.ref ?? ""} ${run?.difficulty ?? ""}`.toLowerCase();
  if (d === "expert" || d.includes("double_black") || /double[\\s_-]*black/.test(labels)) return -1;
  if (/black|advanced|difficult/.test(d) || /\\bblack\\b/.test(labels)) return 45 * FT;
  if (/easy|beginner|novice|intermediate|moderate|green|blue/.test(d) || /\\b(green|blue)\\b/.test(labels)) return 70 * FT;
  return 60 * FT;
}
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
    this.message = "Checking baked tree pack…";
    this.builtTrees = 0;
    this.rebuilt = 0;
    this.lastUpdate = 0;
    this.lastLodCounts = [0, 0, 0, 0];
    this.clearingBuckets = new Map();
    this.clearingRunCount = 0;
    this.clearingSegmentCount = 0;
    this.culledBatches = 0;
  }

  async _loadModels() {
    for (let level = 0; level < LOD_FILES.length; level++) {
      this.message = "Loading tree LOD " + (level + 1) + "/4…";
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
      this.message = "Checking baked tree pack…";
      await this.store.ready();
      if (!this.store.info.ok) {
        throw new Error("Baked tree pack unavailable: " + this.store.info.status);
      }
      this.message = "Loading four GLB tree LODs…";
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

  setClearingRuns(runs = [], lifts = []) {
    const buckets = new Map();
    let runCount = 0, segmentCount = 0;
    const addSegment = (a, b, radius, protectedRun = false) => {
      if (!a || !b || !Number.isFinite(a[0]) || !Number.isFinite(a[1]) ||
          !Number.isFinite(b[0]) || !Number.isFinite(b[1]) ||
          Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.01) return;
      const segment = { ax:a[0], az:a[1], bx:b[0], bz:b[1], radius, protected:protectedRun };
      const minX=Math.floor((Math.min(a[0],b[0])-radius)/CH), maxX=Math.floor((Math.max(a[0],b[0])+radius)/CH);
      const minZ=Math.floor((Math.min(a[1],b[1])-radius)/CH), maxZ=Math.floor((Math.max(a[1],b[1])+radius)/CH);
      for(let x=minX;x<=maxX;x++) for(let z=minZ;z<=maxZ;z++) {
        const key=`${x}_${z}`;
        let list=buckets.get(key);
        if(!list) buckets.set(key,list=[]);
        list.push(segment);
      }
      segmentCount++;
    };
    for (const run of runs) {
      const width=runWidth(run);
      if (!Array.isArray(run.line) || run.line.length<2) continue;
      if (width>0) runCount++;
      for(let i=0;i<run.line.length-1;i++) addSegment(run.line[i],run.line[i+1],width<0?40*FT:width*0.5,width<0);
    }
    for (const lift of lifts) {
      if (!Array.isArray(lift.line) || lift.line.length<2) continue;
      for(let i=0;i<lift.line.length-1;i++) addSegment(lift.line[i],lift.line[i+1],LIFT_CLEARING_RADIUS);
    }
    this.clearingBuckets=buckets;
    this.clearingRunCount=runCount;
    this.clearingSegmentCount=segmentCount;
    for(const batch of this.clusters.values()) {
      if(batch.mesh) batch.mesh.dispose(false,false);
      batch.mesh=null; batch.lod=-1; batch.n=0; batch.empty=false; batch.clearedTrees=0;
    }
    this.builtTrees=0;
  }

  _insideClearing(x,z) {
    const segments=this.clearingBuckets.get(cellKey(x,z));
    if(!segments) return false;
    for(const seg of segments) {
      if(!seg.protected) continue;
      const dx=seg.bx-seg.ax,dz=seg.bz-seg.az,len2=dx*dx+dz*dz;
      const t=clamp(((x-seg.ax)*dx+(z-seg.az)*dz)/len2,0,1);
      const ex=x-(seg.ax+dx*t),ez=z-(seg.az+dz*t);
      if(ex*ex+ez*ez<=seg.radius*seg.radius) return false;
    }
    for(const seg of segments) {
      if(seg.protected) continue;
      const dx=seg.bx-seg.ax,dz=seg.bz-seg.az,len2=dx*dx+dz*dz;
      const t=clamp(((x-seg.ax)*dx+(z-seg.az)*dz)/len2,0,1);
      const ex=x-(seg.ax+dx*t),ez=z-(seg.az+dz*t);
      if(ex*ex+ez*ez<=seg.radius*seg.radius) return true;
    }
    return false;
  }

  _indexStore() {
    for (const key of this.store.chunkKeys()) {
      const [ci, cj] = key.split("_").map(Number);
      if (!Number.isFinite(ci) || !Number.isFinite(cj)) continue;
      const id = ci + "_" + cj;
      const bi = Math.floor(ci / BATCH_CHUNKS), bj = Math.floor(cj / BATCH_CHUNKS);
      const batchId = bi + "_" + bj;
      let batch = this.clusters.get(batchId);
      if (!batch) {
        batch = { bi, bj, sources: [], mesh: null, lod: -1, n: 0, level: 99, empty: false };
        this.clusters.set(batchId, batch);
      }
      batch.sources.push({ ci, cj, key });
    }
  }

  _distance(batch, cam) {
    const x0 = batch.bi * BATCH_M, z0 = batch.bj * BATCH_M;
    const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + BATCH_M));
    const dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + BATCH_M));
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

  // Build the same world transform as the Three.js tree field, fitted to the GLB bounds.
  _matrix(x, z, radius) {
    const source = this.lods[0];
    if (!source) return null;
    const y = this.terrain.getHeight(x, z);
    if (y === undefined) return null;
    const bounds = source.getBoundingInfo().boundingBox;
    const width = Math.max(0.001, bounds.maximum.x - bounds.minimum.x, bounds.maximum.z - bounds.minimum.z);
    const modelHeight = Math.max(0.001, bounds.maximum.y - bounds.minimum.y);
    const elevM = y + ELEV0;
    const ef = clamp(1 - (elevM - 1850) / 700, 0.45, 1);
    const height = Math.min(15.24, clamp(8.5 * radius, 2.5, 48) * ef);
    const treeRadius = clamp(1.3 * radius, 0.7, 7) * (0.6 + 0.4 * ef);
    const variation = 0.85 + 0.25 * hash(x, z, 2);
    const scaleXZ = (2 * treeRadius * variation) / width;
    const scaleY = (height * variation) / modelHeight;
    const angle = hash(x, z, 1) * Math.PI * 2;
    return Matrix.Compose(
      new Vector3(scaleXZ, scaleY, scaleXZ),
      Quaternion.RotationAxis(Axis.Y, angle),
      new Vector3(x, y - 0.2 - bounds.minimum.y * scaleY, z)
    );
  }

  // Swap the shared GLB geometry/material and give this source chunk conservative bounds.
  _applyLod(mesh, lod, batch) {
    const source = this.lods[lod];
    if (!source?.geometry) return;
    source.geometry.applyToMesh(mesh);
    mesh.material = source.material;
    const min = new Vector3(batch.bi * BATCH_M - 12, -100, batch.bj * BATCH_M - 12);
    const max = new Vector3((batch.bi + 1) * BATCH_M + 12, 250, (batch.bj + 1) * BATCH_M + 12);
    mesh.setBoundingInfo(new BoundingInfo(min, max));
  }

  // Mirrors the Three.js implementation: one source chunk per batch and
  // two complete nearest-first batches built per render update.
  _buildBatch(batch) {
    let total = 0, level = 0;
    const sources = [];
    for (const src of batch.sources) {
      const data = this.store.getChunk(src.ci, src.cj);
      if (!data?.length) continue;
      const terrainLevel = this.terrain.levelAt((src.ci + 0.5) * CH, (src.cj + 0.5) * CH);
      if (terrainLevel === undefined) return false;
      level = Math.max(level, terrainLevel);
      total += data.length / 3;
      sources.push({ ...src, data });
    }
    if (!total) { batch.empty = true; return true; }

    const matrices = new Float32Array(total * 16);
    let count = 0;
    for (const src of sources) {
      for (let i = 0; i < src.data.length; i += 3) {
        const x = src.ci * CH + src.data[i] / 10;
        const z = src.cj * CH + src.data[i + 1] / 10;
        const transform = this._matrix(x, z, src.data[i + 2] / 10);
        if (!transform) continue;
        transform.copyToArray(matrices, count * 16);
        count++;
      }
    }
    batch.clearedTrees = clearedTrees;
    if (!count) { batch.empty = true; batch.n = 0; return true; }

    const distance = this._distance(batch, this.camera.position);
    const initialLod = this._lodFor(distance, -1);
    const source = this.lods[0];
    const mesh = source.clone("forest-chunk-" + batch.bi + "_" + batch.bj, null, true);
    if (!mesh) return false;
    mesh.setEnabled(true);
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = false;
    mesh.position.set(0, 0, 0);
    mesh.rotationQuaternion = Quaternion.Identity();
    mesh.scaling.set(1, 1, 1);
    this._applyLod(mesh, initialLod, batch);
    mesh.thinInstanceSetBuffer("matrix", matrices.subarray(0, count * 16), 16, true);

    if (batch.mesh) batch.mesh.dispose(false, false);
    batch.mesh = mesh;
    batch.n = count;
    batch.level = level;
    batch.lod = initialLod;
    batch.empty = false;
    this.builtTrees += count;
    this.rebuilt++;
    return true;
  }

  update(now = performance.now(), lastCameraMove = 0) {
    if (!this.loaded) return;
    // Keep bookkeeping/LOD responsive, but don't scan and build batches every frame.
    if (now - this.lastUpdate < 120) return;
    this.lastUpdate = now;
    const allowBuild = now - lastCameraMove > 300;
    const cam = this.camera.position;
    const pending = [], refinements = [];
    const frustumPlanes = this.camera.getFrustumPlanes();
    this.culledBatches = 0;
    for (const batch of this.clusters.values()) {
      const distance = this._distance(batch, cam);
      if (!batch.mesh && !batch.empty) {
        const cx = (batch.bi + 0.5) * BATCH_M;
        const cz = (batch.bj + 0.5) * BATCH_M;
        if (this.terrain.levelAt(cx, cz) !== undefined) pending.push({ batch, distance });
        continue;
      }
      if (!batch.mesh) continue;
      batch.mesh.isVisible = batch.mesh.isInFrustum(frustumPlanes);
      if (!batch.mesh.isVisible) { this.culledBatches++; continue; }

      const cx = (batch.bi + 0.5) * BATCH_M;
      const cz = (batch.bj + 0.5) * BATCH_M;
      const level = this.terrain.levelAt(cx, cz);
      if (level !== undefined && level < batch.level) refinements.push({ batch, distance });

      const lod = this._lodFor(distance, batch.lod);
      if (lod !== batch.lod) {
        this._applyLod(batch.mesh, lod, batch);
        batch.lod = lod;
      }
    }

    if (!allowBuild) return;
    pending.sort((a, b) => a.distance - b.distance);
    refinements.sort((a, b) => a.distance - b.distance);
    let budget = 1;
    for (const item of pending) {
      if (budget <= 0) break;
      if (this._buildBatch(item.batch)) budget--;
    }
    for (const item of refinements) {
      if (budget <= 0) break;
      if (this._buildBatch(item.batch)) budget--;
    }
  }

  stats() {
    if (!this.loaded) return this.message;
    let trees = 0, visible = 0, cleared = 0, lod0 = 0, lod1 = 0, lod2 = 0, lod3 = 0;
    for (const batch of this.clusters.values()) {
      cleared += batch.clearedTrees || 0;
      if (!batch.mesh) continue;
      trees += batch.n; visible++;
      if (batch.lod === 0) lod0++;
      else if (batch.lod === 1) lod1++;
      else if (batch.lod === 2) lod2++;
      else lod3++;
    }
    return trees.toLocaleString() + "/" + this.store.info.trees.toLocaleString() +
      " trees · " + visible + "/" + this.clusters.size + " chunks · LOD " +
      lod0 + "/" + lod1 + "/" + lod2 + "/" + lod3 +
      " · " + this.culledBatches + " culled · " + cleared + " cleared · " + this.clearingRunCount + " runs";
  }
}
