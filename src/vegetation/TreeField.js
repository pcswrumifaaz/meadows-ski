// Draws baked trees as instanced meshes, one per 256 m chunk, with 3 levels of detail by distance.
// Needs: terrain.getHeight / terrain.levelAt, camera, and a store with ready()/getChunk()/info (injectable for tests).
import * as THREE from 'three';
import * as defaultStore from './TreeStore.js';
import { makeConifer } from './TreeModel.js';
import { CHUNK_M as CH } from './treeFormat.js';
import { CONFIG } from '../core/config.js';

export const LOD = [{ max: 220 }, { max: 700 }, { max: 1800 }]; // meters from the camera to the chunk
const BUILDS_PER_UPDATE = 2, ELEV0 = CONFIG.origin.elevM;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** Slight elevation tint: a little darker and deeper green low down, a little lighter and bluer high up, neutral near 1750 m. Multiplies the tree colour. */
export function elevationTint(elevM) {
  const lo = clamp((1750 - elevM) / 350, 0, 1), hi = clamp((elevM - 1750) / 350, 0, 1);
  return [1 - 0.10 * lo - 0.03 * hi, 1 - 0.05 * lo + 0.04 * hi, 1 - 0.10 * lo + 0.12 * hi];
}
const hash = (x, z, s) => { const v = Math.sin(x * 12.9898 + z * 78.233 + s * 37.719) * 43758.5453; return v - Math.floor(v); };

/** Tree size from the detected crown radius r (m) and ground elevation (m). Heights are estimates, shrinking toward the treeline. */
export function treeSize(r, elevM) {
  const ef = clamp(1 - (elevM - 1850) / 700, 0.45, 1);
  return { height: clamp(8.5 * r, 2.5, 48) * ef, radius: clamp(1.3 * r, 0.7, 7) * (0.6 + 0.4 * ef) };
}

export class TreeField {
  constructor(scene, terrain, camera, store = defaultStore) {
    this.terrain = terrain; this.camera = camera; this.store = store;
    this.group = new THREE.Group(); scene.add(this.group);
    this.geoms = [0, 1, 2].map(makeConifer);
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
    this.chunks = new Map(); this.rebuilt = 0;
  }

  _lodFor(dist, cur) {
    const l = dist < LOD[0].max ? 0 : dist < LOD[1].max ? 1 : 2;
    if (cur >= 0 && Math.abs(l - cur) === 1) { const b = LOD[Math.min(l, cur)].max; if (Math.abs(dist - b) < 0.12 * b) return cur; } // hysteresis
    return l;
  }

  _prepare(ch, data) { // instance matrices + colors, sitting on the terrain; null if the ground is not loaded yet
    const cx = (ch.ci + 0.5) * CH, cz = (ch.cj + 0.5) * CH, lvl = this.terrain.levelAt(cx, cz);
    if (lvl === undefined) return false;
    const n = data.length / 3, mats = new Float32Array(n * 16), cols = new Float32Array(n * 3);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    let sumY = 0;
    for (let i = 0; i < n; i++) {
      const x = ch.ci * CH + data[3 * i] / 10, z = ch.cj * CH + data[3 * i + 1] / 10, r = data[3 * i + 2] / 10;
      const y = this.terrain.getHeight(x, z) ?? 0, sz = treeSize(r, y + ELEV0), v = 0.85 + 0.25 * hash(x, z, 2), tn = elevationTint(y + ELEV0);
      p.set(x, y - 0.2, z); q.setFromAxisAngle(up, hash(x, z, 1) * Math.PI * 2); s.set(2 * sz.radius, sz.height, 2 * sz.radius);
      m4.compose(p, q, s).toArray(mats, i * 16); cols.set([v * 0.95 * tn[0], v * tn[1], v * 0.95 * tn[2]], i * 3); sumY += y;
    }
    ch.n = n; ch.mats = mats; ch.cols = cols; ch.lvl = lvl; ch.center = new THREE.Vector3(cx, n ? sumY / n : 0, cz);
    return true;
  }

  _show(ch, lod) {
    if (ch.mesh) { this.group.remove(ch.mesh); ch.mesh.dispose(); }
    const m = new THREE.InstancedMesh(this.geoms[lod], this.mat, ch.n);
    m.instanceMatrix.array.set(ch.mats); m.instanceMatrix.needsUpdate = true;
    m.instanceColor = new THREE.InstancedBufferAttribute(ch.cols.slice(), 3);
    m.boundingSphere = new THREE.Sphere(ch.center, CH * 0.75 + 60); // chunk-wide sphere for frustum culling
    this.group.add(m); ch.mesh = m; ch.lod = lod;
  }

  update() {
    const st = this.store; st.ready(); if (!st.info.ok) return;
    const cam = this.camera.position, R = LOD[2].max, want = new Set(); let budget = BUILDS_PER_UPDATE;
    const dist = (ci, cj) => Math.hypot(Math.max(ci * CH - cam.x, 0, cam.x - (ci + 1) * CH), Math.max(cj * CH - cam.z, 0, cam.z - (cj + 1) * CH));
    const near = [];
    for (let ci = Math.floor((cam.x - R) / CH); ci <= Math.floor((cam.x + R) / CH); ci++)
      for (let cj = Math.floor((cam.z - R) / CH); cj <= Math.floor((cam.z + R) / CH); cj++) {
        const d = dist(ci, cj), data = st.getChunk(ci, cj);
        if (d <= R && data && data.length) near.push({ ci, cj, d, data, key: `${ci}_${cj}` });
      }
    near.sort((a, b) => a.d - b.d);
    for (const c of near) {
      want.add(c.key); let ch = this.chunks.get(c.key);
      if (!ch) { if (budget <= 0) continue; ch = { ci: c.ci, cj: c.cj, lod: -1, mesh: null }; if (!this._prepare(ch, c.data)) continue; this.chunks.set(c.key, ch); budget--; }
      else if (budget > 0 && this.terrain.levelAt((c.ci + 0.5) * CH, (c.cj + 0.5) * CH) < ch.lvl) { if (this._prepare(ch, c.data)) { ch.lod = -1; this.rebuilt++; budget--; } } // finer ground arrived: re-seat trees
      const lod = this._lodFor(c.d, ch.lod); if (lod !== ch.lod) this._show(ch, lod);
    }
    for (const [k, ch] of this.chunks) {
      const [ci, cj] = k.split('_').map(Number);
      if (!want.has(k) && dist(ci, cj) > R * 1.15) { if (ch.mesh) { this.group.remove(ch.mesh); ch.mesh.dispose(); } this.chunks.delete(k); }
    }
  }

  stats() {
    let n = 0; for (const ch of this.chunks.values()) n += ch.mesh ? ch.n : 0;
    return `trees ${n} in ${this.chunks.size} chunks, store: ${this.store.info.status} [${Math.round(this.store.info.trees)}]`;
  }
}
