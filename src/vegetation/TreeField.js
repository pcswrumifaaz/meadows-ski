// Draws the complete baked forest in 1 km batches. Each batch uses one instanced draw call
// and swaps among four shared geometry LODs; it remains in the scene at every distance.
import * as THREE from 'three';
import * as defaultStore from './TreeStore.js';
import { loadTreeLodModels } from './TreeModel.js';
import { CHUNK_M as CH } from './treeFormat.js';
import { CONFIG } from '../core/config.js';

// Textured crossed-card trees begin at 55 m; only the immediate foreground stays fully 3D.
// Subtle texture LOD steps: preserve the silhouette while removing fine branch detail.
export const LOD = [{ max: 120 }, { max: 300 }, { max: 650 }, { max: Infinity }];
// One source chunk per batch gives the LOD system useful distance precision without per-tree updates.
const BATCH_CHUNKS = 1, BATCH_M = CH * BATCH_CHUNKS;
const CLUSTERS_PER_UPDATE = 2, ELEV0 = CONFIG.origin.elevM;
const LOD_BOUNDS = LOD.slice(0, -1).map(x => x.max);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Slight elevation tint: darker low down, lighter/bluer near treeline. */
export function elevationTint(elevM) {
  const lo = clamp((1750 - elevM) / 350, 0, 1), hi = clamp((elevM - 1750) / 350, 0, 1);
  return [1 - 0.10 * lo - 0.03 * hi, 1 - 0.05 * lo + 0.04 * hi, 1 - 0.10 * lo + 0.12 * hi];
}
const hash = (x, z, s) => { const v = Math.sin(x * 12.9898 + z * 78.233 + s * 37.719) * 43758.5453; return v - Math.floor(v); };

// Difficulty-based piste widths plus a dedicated lift clearance. Units are metres internally.
const FT = 0.3048, MAX_TREE_HEIGHT = 50 * FT, LIFT_CLEARING_RADIUS = 40 * FT;
const cellKey = (x,z) => `${Math.floor(x/CH)}_${Math.floor(z/CH)}`;
function runWidth(run) {
 const d=String(run?.difficulty??'').toLowerCase().replace(/[ -]+/g,'_');
 const labels=`${run?.name??''} ${run?.ref??''} ${run?.difficulty??''}`.toLowerCase();
 if(d==='expert'||d.includes('double_black')||/double[\s_-]*black/.test(labels)) return -1;
 if(/black|advanced|difficult/.test(d)||/\bblack\b/.test(labels)) return 45*FT;
 if(/easy|beginner|novice|intermediate|moderate|green|blue/.test(d)||/\b(green|blue)\b/.test(labels)) return 70*FT;
 return 60*FT;
}
/** Tree size from detected crown radius and ground elevation. */
export function treeSize(r, elevM) {
  const ef = clamp(1 - (elevM - 1850) / 700, 0.45, 1);
  return { height: Math.min(MAX_TREE_HEIGHT, clamp(8.5 * r, 2.5, 48) * ef), radius: clamp(1.3 * r, 0.7, 7) * (0.6 + 0.4 * ef) };
}

export class TreeField {
  constructor(scene, terrain, camera, store = defaultStore) {
    this.terrain = terrain; this.camera = camera; this.store = store;
    this.group = new THREE.Group(); scene.add(this.group);
    // Load the four GLB source models; the existing instanced batches and distance LODs stay unchanged.
    this.geoms = [];
    this.materials = [];
    this.modelsReady = false;
    this.modelError = null;
    this._modelLoad = loadTreeLodModels().then(({ geometries, materials }) => {
      this.geoms = geometries;
      this.materials = materials;
      this.modelsReady = true;
    }).catch(error => {
      this.modelError = error;
      console.error('Unable to load Meadows tree LOD models:', error);
    });
    this.clusters = new Map(); this.indexed = false; this.rebuilt = 0; this.builtTrees = 0;
    this._frustum = new THREE.Frustum(); this._viewProjection = new THREE.Matrix4(); this.culledBatches = 0;
    this.clearingBuckets = new Map(); this.clearingRunCount = 0; this.clearingSegmentCount = 0;
  }

  /** Build a spatial index of tree-clearing piste segments and rebuild batches with the new mask. */
  setClearingRuns(runs = [], lifts = []) {
    const buckets = new Map();
    let runCount = 0, segmentCount = 0;
    for (const run of runs) {
      const width = runWidth(run);
      if (width === 0 || !Array.isArray(run.line) || run.line.length < 2) continue;
      if (width > 0) runCount++;
      for (let i = 0; i < run.line.length - 1; i++) {
        const a = run.line[i], b = run.line[i + 1];
        if (!a || !b || !Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) continue;
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.01) continue;
        const protectedRun = width < 0;
        const radius = protectedRun ? 40 * FT : width * 0.5;
        const segment={ax:a[0],az:a[1],bx:b[0],bz:b[1],radius,protected:protectedRun};
        const minX=Math.floor((Math.min(a[0],b[0])-radius)/CH), maxX=Math.floor((Math.max(a[0],b[0])+radius)/CH);
        const minZ=Math.floor((Math.min(a[1],b[1])-radius)/CH), maxZ=Math.floor((Math.max(a[1],b[1])+radius)/CH);
        for (let ci = minX; ci <= maxX; ci++) for (let cj = minZ; cj <= maxZ; cj++) {
          const key = `${ci}_${cj}`;
          let list = buckets.get(key);
          if (!list) buckets.set(key, list = []);
          list.push(segment);
        }
        segmentCount++;
      }
    }
    for (const lift of lifts) {
      if (!Array.isArray(lift.line) || lift.line.length<2) continue;
      for(let i=0;i<lift.line.length-1;i++){
        const a=lift.line[i],b=lift.line[i+1]; if(!a||!b||Math.hypot(b[0]-a[0],b[1]-a[1])<0.01) continue;
        const radius=LIFT_CLEARING_RADIUS, segment={ax:a[0],az:a[1],bx:b[0],bz:b[1],radius,lift:true};
        const minX=Math.floor((Math.min(a[0],b[0])-radius)/CH),maxX=Math.floor((Math.max(a[0],b[0])+radius)/CH);
        const minZ=Math.floor((Math.min(a[1],b[1])-radius)/CH),maxZ=Math.floor((Math.max(a[1],b[1])+radius)/CH);
        for(let ci=minX;ci<=maxX;ci++)for(let cj=minZ;cj<=maxZ;cj++){const key=`${ci}_${cj}`;let list=buckets.get(key);if(!list)buckets.set(key,list=[]);list.push(segment);}
      }
    }
    this.clearingBuckets = buckets;
    this.clearingRunCount = runCount;
    this.clearingSegmentCount = segmentCount;

    // Piste data can arrive after the first forest batches were built. Invalidate them
    // so the next normal, budgeted update rebuilds them with the corridor mask.
    for (const batch of this.clusters.values()) {
      if (batch.mesh) this.group.remove(batch.mesh);
      batch.mesh = null; batch.lod = -1; batch.n = 0; batch.empty = false; batch.clearedTrees = 0;
    }
    this.builtTrees = 0;
  }

  _insideClearing(x, z) {
    const segments = this.clearingBuckets.get(cellKey(x, z));
    if (!segments) return false;
    for (const seg of segments) {
      if (!seg.protected) continue;
      const dx = seg.bx - seg.ax, dz = seg.bz - seg.az;
      const len2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - seg.ax) * dx + (z - seg.az) * dz) / len2));
      const px = seg.ax + dx * t, pz = seg.az + dz * t;
      const ex = x - px, ez = z - pz;
      if (ex * ex + ez * ez <= seg.radius * seg.radius) return false;
    }
    for (const seg of segments) {
      if (seg.protected) continue;
      const dx = seg.bx - seg.ax, dz = seg.bz - seg.az, len2 = dx*dx + dz*dz;
      const u = Math.max(0, Math.min(1, ((x-seg.ax)*dx + (z-seg.az)*dz) / len2));
      const ex=x-(seg.ax+dx*u), ez=z-(seg.az+dz*u);
      if (ex*ex+ez*ez <= seg.radius*seg.radius) return true;
    }
    return false;
  }

  _indexStore() {
    const keys = this.store.chunkKeys ? this.store.chunkKeys() : [];
    for (const key of keys) {
      const [ci, cj] = key.split('_').map(Number);
      if (!Number.isFinite(ci) || !Number.isFinite(cj)) continue;
      const bi = Math.floor(ci / BATCH_CHUNKS), bj = Math.floor(cj / BATCH_CHUNKS), id = `${bi}_${bj}`;
      let batch = this.clusters.get(id);
      if (!batch) {
        batch = { bi, bj, sources: [], mesh: null, lod: -1, level: 99, n: 0, empty: false };
        this.clusters.set(id, batch);
      }
      batch.sources.push({ ci, cj, key });
    }
    this.indexed = true;
  }

  _distance(batch, cam) {
    const x0 = batch.bi * BATCH_M, z0 = batch.bj * BATCH_M;
    const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + BATCH_M));
    const dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + BATCH_M));
    return Math.hypot(dx, dz);
  }

  _lodFor(dist, current) {
    let lod = dist < LOD_BOUNDS[0] ? 0 : dist < LOD_BOUNDS[1] ? 1 : dist < LOD_BOUNDS[2] ? 2 : 3;
    if (current >= 0 && lod !== current) {
      const boundary = LOD_BOUNDS[Math.min(lod, current)];
      if (Number.isFinite(boundary) && Math.abs(dist - boundary) < boundary * 0.14) return current;
    }
    return lod;
  }

  _buildBatch(batch) {
    let total = 0, level = 0;
    const sources = [];
    for (const src of batch.sources) {
      const data = this.store.getChunk(src.ci, src.cj);
      if (!data || !data.length) continue;
      const lvl = this.terrain.levelAt((src.ci + 0.5) * CH, (src.cj + 0.5) * CH);
      if (lvl === undefined) return false; // wait until terrain for every source chunk is available
      level = Math.max(level, lvl);
      total += data.length / 3;
      sources.push({ ...src, data });
    }
    if (!total) { batch.empty = true; return true; }

    const matrices = new Float32Array(total * 16), colors = new Float32Array(total * 3);
    const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3(), position = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    let count = 0, sumY = 0, clearedTrees = 0;
    for (const src of sources) {
      const { ci, cj, data } = src;
      for (let i = 0; i < data.length; i += 3) {
        const x = ci * CH + data[i] / 10, z = cj * CH + data[i + 1] / 10, radius = data[i + 2] / 10;
        if (this._insideClearing(x, z)) { clearedTrees++; continue; }
        const y = this.terrain.getHeight(x, z);
        if (y === undefined) continue;
        const size = treeSize(radius, y + ELEV0), variation = 0.85 + 0.25 * hash(x, z, 2), tint = elevationTint(y + ELEV0);
        position.set(x, y - 0.2, z);
        rotation.setFromAxisAngle(up, hash(x, z, 1) * Math.PI * 2);
        scale.set(2 * size.radius, size.height, 2 * size.radius);
        matrix.compose(position, rotation, scale).toArray(matrices, count * 16);
        colors[count * 3] = variation * 0.95 * tint[0];
        colors[count * 3 + 1] = variation * tint[1];
        colors[count * 3 + 2] = variation * 0.95 * tint[2];
        sumY += y; count++;
      }
    }
    batch.clearedTrees = clearedTrees;
    if (!count) { batch.empty = true; batch.n = 0; return true; }

    const cx = (batch.bi + 0.5) * BATCH_M, cz = (batch.bj + 0.5) * BATCH_M;
    const initialLod = this._lodFor(this._distance(batch, this.camera.position), -1);
    const mesh = new THREE.InstancedMesh(this.geoms[initialLod], this.materials[initialLod], count);
    mesh.instanceMatrix.array.set(count === total ? matrices : matrices.subarray(0, count * 16));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(count === total ? colors : colors.slice(0, count * 3), 3);
    mesh.frustumCulled = true;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, sumY / count + 20, cz), BATCH_M * 0.7072 + 260);

    if (batch.mesh) {
      this.group.remove(batch.mesh);
      batch.mesh.dispose?.();
    }
    this.group.add(mesh);
    batch.mesh = mesh; batch.n = count; batch.level = level; batch.lod = initialLod; batch.empty = false;
    this.builtTrees += count; this.rebuilt++;
    return true;
  }

  update() {
    if (!this.modelsReady) return;
    const st = this.store;
    if (!st.info.ok) { st.ready(); return; }
    if (!this.indexed) this._indexStore();

    this.camera.updateMatrixWorld();
    this._viewProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._viewProjection);
    const cam = this.camera.position, pending = [], refinements = [];
    this.culledBatches = 0;
    for (const batch of this.clusters.values()) {
      const d = this._distance(batch, cam);
      if (!batch.mesh && !batch.empty) {
        const cx = (batch.bi + 0.5) * BATCH_M, cz = (batch.bj + 0.5) * BATCH_M;
        if (this.terrain.levelAt(cx, cz) !== undefined) pending.push({ batch, d });
        continue;
      }
      if (!batch.mesh) continue;
      // Explicit conservative camera-frustum test; the renderer also performs its normal GPU depth test
      // so trees hidden behind opaque terrain never contribute visible fragments.
      const inView = this._frustum.intersectsSphere(batch.mesh.boundingSphere);
      batch.mesh.visible = inView;
      if (!inView) { this.culledBatches++; continue; }
      const cx = (batch.bi + 0.5) * BATCH_M, cz = (batch.bj + 0.5) * BATCH_M;
      const level = this.terrain.levelAt(cx, cz);
      if (level !== undefined && level < batch.level) refinements.push({ batch, d });
      const lod = this._lodFor(d, batch.lod);
      if (lod !== batch.lod) {
        batch.mesh.geometry = this.geoms[lod];
        batch.mesh.material = this.materials[lod];
        batch.lod = lod;
      }
    }

    // Build nearest batches first, gradually filling in the entire baked forest without a single-frame spike.
    pending.sort((a, b) => a.d - b.d);
    refinements.sort((a, b) => a.d - b.d);
    let budget = CLUSTERS_PER_UPDATE;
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
    let trees = 0, cleared = 0, visibleBatches = 0, lod0 = 0, lod1 = 0, lod2 = 0, lod3 = 0;
    for (const batch of this.clusters.values()) {
      cleared += batch.clearedTrees || 0;
      if (!batch.mesh) continue;
      trees += batch.n; visibleBatches++;
      if (batch.lod === 0) lod0++; else if (batch.lod === 1) lod1++; else if (batch.lod === 2) lod2++; else lod3++;
    }
    return `${this.modelError ? 'tree models failed to load; ' : ''}trees ${trees}/${Math.round(this.store.info.trees)} (cleared ${cleared}; ${this.clearingRunCount} piste runs (green/blue 70 ft, black 45 ft) + 80 ft lift corridors), batches ${visibleBatches}/${this.clusters.size} (${this.culledBatches} frustum-culled), LOD ${lod0}/${lod1}/${lod2}/${lod3}, store: ${this.store.info.status}`;
  }
}
