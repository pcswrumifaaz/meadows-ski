
import * as THREE from 'three';
import * as defaultStore from './TreeStore.js';
import { makeConifer } from './TreeModel.js';
import { CHUNK_M as CH } from './treeFormat.js';
import { CONFIG } from '../core/config.js';

// Four LOD levels, measured from the nearest edge of a chunk.
export const LOD = [
  { max: 250 },
  { max: 750 },
  { max: 1800 },
  { max: 3500 }
];

const BUILDS_PER_UPDATE = 2;
const UPDATE_INTERVAL = 120;
const ELEV0 = CONFIG.origin.elevM;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function elevationTint(elevM) {
  const lo = clamp((1750 - elevM) / 350, 0, 1);
  const hi = clamp((elevM - 1750) / 350, 0, 1);

  return [
    1 - 0.10 * lo - 0.03 * hi,
    1 - 0.05 * lo + 0.04 * hi,
    1 - 0.10 * lo + 0.12 * hi
  ];
}

const hash = (x, z, s) => {
  const v = Math.sin(
    x * 12.9898 + z * 78.233 + s * 37.719
  ) * 43758.5453;

  return v - Math.floor(v);
};

export function treeSize(r, elevM) {
  const ef = clamp(1 - (elevM - 1850) / 700, 0.45, 1);

  return {
    height: clamp(8.5 * r, 2.5, 48) * ef,
    radius: clamp(1.3 * r, 0.7, 7) * (0.6 + 0.4 * ef)
  };
}

export class TreeField {
  constructor(scene, terrain, camera, store = defaultStore) {
    this.terrain = terrain;
    this.camera = camera;
    this.store = store;

    this.group = new THREE.Group();
    scene.add(this.group);

    // Shared geometry across all chunks.
    this.geoms = [0, 1, 2, 3].map(makeConifer);

    this.mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      side: THREE.DoubleSide
    });

    this.chunks = new Map();

    this.rebuilt = 0;
    this.lastUpdate = 0;
    this.readyStarted = false;
  }

  _distance(ci, cj, cam) {
    const x0 = ci * CH;
    const x1 = x0 + CH;
    const z0 = cj * CH;
    const z1 = z0 + CH;

    return Math.hypot(
      Math.max(x0 - cam.x, 0, cam.x - x1),
      Math.max(z0 - cam.z, 0, cam.z - z1)
    );
  }

  _lodFor(dist, cur) {
    let lod = 0;

    while (lod < LOD.length - 1 && dist >= LOD[lod].max) {
      lod++;
    }

    // Hysteresis prevents rapid switching near boundaries.
    if (cur >= 0 && Math.abs(lod - cur) === 1) {
      const boundary = LOD[Math.min(lod, cur)].max;

      if (Math.abs(dist - boundary) < boundary * 0.12) {
        return cur;
      }
    }

    return lod;
  }

  _prepare(ch, data) {
    const cx = (ch.ci + 0.5) * CH;
    const cz = (ch.cj + 0.5) * CH;

    const lvl = this.terrain.levelAt(cx, cz);

    if (lvl === undefined) return false;

    const n = data.length / 3;

    const mats = new Float32Array(n * 16);
    const cols = new Float32Array(n * 3);

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    let sumY = 0;

    for (let i = 0; i < n; i++) {
      const x = ch.ci * CH + data[3 * i] / 10;
      const z = ch.cj * CH + data[3 * i + 1] / 10;
      const r = data[3 * i + 2] / 10;

      const y = this.terrain.getHeight(x, z) ?? 0;

      const sz = treeSize(r, y + ELEV0);
      const v = 0.85 + 0.25 * hash(x, z, 2);
      const tn = elevationTint(y + ELEV0);

      p.set(x, y - 0.2, z);

      q.setFromAxisAngle(
        up,
        hash(x, z, 1) * Math.PI * 2
      );

      s.set(
        2 * sz.radius,
        sz.height,
        2 * sz.radius
      );

      m4.compose(p, q, s);
      m4.toArray(mats, i * 16);

      cols.set([
        v * 0.95 * tn[0],
        v * tn[1],
        v * 0.95 * tn[2]
      ], i * 3);

      sumY += y;
    }

    ch.n = n;
    ch.mats = mats;
    ch.cols = cols;
    ch.lvl = lvl;

    ch.center = new THREE.Vector3(
      cx,
      n ? sumY / n : 0,
      cz
    );

    // If a mesh already exists, update its buffers instead
    // of destroying and recreating it.
    if (ch.mesh) {
      ch.mesh.instanceMatrix.array.set(mats);
      ch.mesh.instanceMatrix.needsUpdate = true;

      if (ch.mesh.instanceColor) {
        ch.mesh.instanceColor.array.set(cols);
        ch.mesh.instanceColor.needsUpdate = true;
      }

      ch.mesh.count = n;
      ch.mesh.boundingSphere = new THREE.Sphere(
        ch.center,
        CH * 0.75 + 60
      );
    }

    return true;
  }

  _show(ch, lod) {
    // Create the InstancedMesh only once per chunk.
    if (!ch.mesh) {
      const m = new THREE.InstancedMesh(
        this.geoms[lod],
        this.mat,
        ch.n
      );

      m.instanceMatrix.array.set(ch.mats);
      m.instanceMatrix.needsUpdate = true;

      m.instanceColor = new THREE.InstancedBufferAttribute(
        ch.cols.slice(),
        3
      );

      m.boundingSphere = new THREE.Sphere(
        ch.center,
        CH * 0.75 + 60
      );

      m.frustumCulled = true;

      this.group.add(m);
      ch.mesh = m;
    } else {
      // Switch shared geometry without rebuilding the mesh.
      ch.mesh.geometry = this.geoms[lod];
    }

    ch.lod = lod;
  }

  update() {
    const now = performance.now();

    // Avoid scanning all surrounding chunks every frame.
    if (now - this.lastUpdate < UPDATE_INTERVAL) return;

    this.lastUpdate = now;

    const st = this.store;

    if (!this.readyStarted) {
      this.readyStarted = true;
      st.ready();
    }

    if (!st.info.ok) return;

    const cam = this.camera.position;
    const R = LOD[LOD.length - 1].max;

    const want = new Set();
    const near = [];

    let budget = BUILDS_PER_UPDATE;

    const minI = Math.floor((cam.x - R) / CH);
    const maxI = Math.floor((cam.x + R) / CH);
    const minJ = Math.floor((cam.z - R) / CH);
    const maxJ = Math.floor((cam.z + R) / CH);

    for (let ci = minI; ci <= maxI; ci++) {
      for (let cj = minJ; cj <= maxJ; cj++) {
        const d = this._distance(ci, cj, cam);

        if (d > R) continue;

        const key = `${ci}_${cj}`;
        const data = st.getChunk(ci, cj);

        if (!data || !data.length) continue;

        want.add(key);

        near.push({
          ci,
          cj,
          d,
          data,
          key
        });
      }
    }

    near.sort((a, b) => a.d - b.d);

    for (const c of near) {
      let ch = this.chunks.get(c.key);

      if (!ch) {
        if (budget <= 0) continue;

        ch = {
          ci: c.ci,
          cj: c.cj,
          lod: -1,
          mesh: null
        };

        if (!this._prepare(ch, c.data)) continue;

        this.chunks.set(c.key, ch);
        budget--;
      } else {
        const currentLevel = this.terrain.levelAt(
          (c.ci + 0.5) * CH,
          (c.cj + 0.5) * CH
        );

        // Re-seat trees when finer terrain arrives.
        if (
          budget > 0 &&
          currentLevel !== undefined &&
          currentLevel < ch.lvl
        ) {
          if (this._prepare(ch, c.data)) {
            this.rebuilt++;
            budget--;
          }
        }
      }

      const lod = this._lodFor(c.d, ch.lod);

      if (lod !== ch.lod) {
        this._show(ch, lod);
      }
    }

    // Remove chunks outside the unloading radius.
    for (const [key, ch] of this.chunks) {
      if (want.has(key)) continue;

      const d = this._distance(ch.ci, ch.cj, cam);

      if (d > R * 1.12) {
        if (ch.mesh) {
          this.group.remove(ch.mesh);
        }

        this.chunks.delete(key);
      }
    }
  }

  stats() {
    let n = 0;
    const lodCounts = [0, 0, 0, 0];

    for (const ch of this.chunks.values()) {
      if (!ch.mesh) continue;

      n += ch.n;

      if (ch.lod >= 0) {
        lodCounts[ch.lod]++;
      }
    }

    return (
      `trees ${n}, chunks ${this.chunks.size}, ` +
      `LOD [${lodCounts.join('/') }], ` +
      `rebuilt ${this.rebuilt}, ` +
      `store: ${this.store.info.status} ` +
      `[${Math.round(this.store.info.trees)}]`
    );
  }
}
