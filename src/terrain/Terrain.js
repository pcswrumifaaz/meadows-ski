
// Streaming 3-level terrain. API for other modules: getHeight(x,z), getNormal(x,z), update(cx,cz), stats().
// Coarse tiles have quads removed wherever a finer tile covers them (no overlap), and every tile has a skirt to hide cracks.

import * as THREE from 'three';
import { fetchTile, counts, storeInfo } from './TileSource.js';
import { N, spikeStats } from './tileGeom.js';
import { CONFIG } from '../core/config.js';

export const LEVELS = [
  { size: 1024, radius: 1500 },  // 4 m cells
  { size: 2048, radius: 3500 },  // 8 m cells
  { size: 4096, radius: 7000 },  // 16 m cells
  { size: 8192, radius: 14000 }, // 32 m cells
];

// Realistic winter terrain colors.
// Snow begins at 3500 ft (1067 m).
const DEBUG_TINT = false;

const COLORS = {
  forest: [0.16, 0.25, 0.13],
  alpine: [0.34, 0.32, 0.25],
  rock:   [0.32, 0.29, 0.26],
  snow:   [0.88, 0.91, 0.95]
};

const MAX_ACTIVE = 8;
const ELEV0 = CONFIG.origin.elevM;
const Q = N - 1;
const M = N * N;

const EDGES = [
  k => k,
  k => Q * N + k,
  k => k * N,
  k => k * N + Q
];

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const TOP = new Uint32Array(Q * Q * 6);

for (let r = 0, k = 0; r < Q; r++) {
  for (let c = 0; c < Q; c++) {
    const a = r * N + c;
    const d = a + N;
    TOP.set([a, d, a + 1, a + 1, d, d + 1], k);
    k += 6;
  }
}

const TOP_ATTR = new THREE.BufferAttribute(TOP, 1);

export class Terrain {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);

    this.mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95
    });

    const tint = c => new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      color: c
    });

    this.tints = {
      baked: tint(0xff5a5a),
      aws: tint(0x5a8cff)
    };

    this.tiles = new Map();
    this.loading = new Set();
    this.failed = new Map();
    this.keep = new Set();
    this.okMs = [];
    this.errors = 0;
    this.lastError = '';
    this.onTileLoaded = null;
  }

  _wanted(cx, cz, mult) {
    const out = [];

    LEVELS.forEach((L, l) => {
      const R = L.radius * mult;
      const s = L.size;

      for (
        let i = Math.floor((cx - R) / s);
        i <= Math.floor((cx + R) / s);
        i++
      ) {
        for (
          let j = Math.floor((cz - R) / s);
          j <= Math.floor((cz + R) / s);
          j++
        ) {
          const dx = Math.max(
            i * s - cx,
            0,
            cx - (i + 1) * s
          );

          const dz = Math.max(
            j * s - cz,
            0,
            cz - (j + 1) * s
          );

          const d = Math.hypot(dx, dz);

          if (d <= R) {
            out.push({
              l, i, j, d,
              key: `${l}_${i}_${j}`
            });
          }
        }
      }
    });

    return out;
  }

  update(cx, cz) {
    this.keep = new Set(
      this._wanted(cx, cz, 1.25).map(t => t.key)
    );

    for (const [k, t] of this.tiles) {
      if (!this.keep.has(k)) {
        this.tiles.delete(k);
        this._touch(t);
        this._dispose(t);
      }
    }

    this._flush();

    // Coarse levels first so the whole mountain appears with no holes.
    const want = this._wanted(cx, cz, 1).sort(
      (a, b) => b.l - a.l || a.d - b.d
    );

    const now = performance.now();

    for (const t of want) {
      if (this.loading.size >= MAX_ACTIVE) break;
      if (this.tiles.has(t.key) || this.loading.has(t.key)) continue;

      const f = this.failed.get(t.key);

      // Exponential backoff: 3 s, 6 s, 12 s ... max 30 s.
      if (
        f &&
        now - f.t < Math.min(30000, 3000 * 2 ** (f.n - 1))
      ) continue;

      this._load(t);
    }
  }

  _load(t) {
    this.loading.add(t.key);
    const t0 = performance.now();

    fetchTile(t.l, LEVELS[t.l].size, t.i, t.j)
      .then(h => {
        this.loading.delete(t.key);
        this.failed.delete(t.key);

        this.okMs.push(performance.now() - t0);
        if (this.okMs.length > 20) this.okMs.shift();

        if (this.keep.has(t.key)) {
          this._addTile(t, h);
        }
      })
      .catch(e => {
        this.loading.delete(t.key);
        this.errors++;

        this.lastError =
          `L${t.l} after ${Math.round(performance.now() - t0)}ms: ${e.message}`;

        this.failed.set(t.key, {
          t: performance.now(),
          n: (this.failed.get(t.key)?.n || 0) + 1
        });
      });
  }

  _addTile(t, h) {
    const size = LEVELS[t.l].size;

    for (let k = 0; k < h.length; k++) {
      h[k] -= ELEV0;
    }

    const tile = {
      ...t,
      size,
      cell: size / Q,
      heights: h,
      dirty: false,
      src: h.src
    };

    tile.mesh = this._mesh(tile);

    this.tiles.set(t.key, tile);
    this.group.add(tile.mesh);

    this._reindex(tile);
    this._touch(tile);
    this._flush();

    this.onTileLoaded?.(tile);
  }

  _mesh(t) {
    const { heights: h, cell } = t;
    const pos = new Float32Array((M + 4 * N) * 3);

    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const k = (r * N + c) * 3;

        pos[k] = c * cell;
        pos[k + 1] = h[r * N + c];
        pos[k + 2] = r * cell;
      }
    }

    const g = new THREE.BufferGeometry();

    g.setAttribute(
      'position',
      new THREE.BufferAttribute(pos, 3)
    );

    g.setIndex(TOP_ATTR);
    g.computeVertexNormals();

    const nrm = g.attributes.normal.array;
    const col = new Float32Array((M + 4 * N) * 3);

    // Generate realistic winter terrain colors.
    for (let v = 0; v < M; v++) {
      // Convert world height back to absolute elevation in feet.
      const elevationFt = (h[v] + ELEV0) * 3.28084;

      // How steep is this part of the terrain?
      const slope = 1 - nrm[v * 3 + 1];

      // Elevation transitions.
      const forestToAlpine = smooth(2800, 3500, elevationFt);
      const snowCoverage = smooth(3500, 4300, elevationFt);

      // Steeper areas expose more volcanic rock.
      const rockySlope = smooth(0.25, 0.65, slope);

      // Blend forest into alpine terrain.
      let base = COLORS.forest.map((c, a) =>
        c + (COLORS.alpine[a] - c) * forestToAlpine
      );

      // Add exposed rock on steeper slopes.
      base = base.map((c, a) =>
        c + (COLORS.rock[a] - c) * rockySlope
      );

      // Snow increases above 3500 ft.
      // Steep slopes retain more exposed rock.
      const snow = snowCoverage * (1 - rockySlope * 0.65);

      for (let a = 0; a < 3; a++) {
        col[v * 3 + a] =
          base[a] + (COLORS.snow[a] - base[a]) * snow;
      }
    }

    // Skirts hide cracks between terrain tiles.
    const depth = Math.max(10, 4 * cell);

    EDGES.forEach((edge, e) => {
      for (let k = 0; k < N; k++) {
        const m = edge(k);
        const s = M + e * N + k;

        pos[s * 3] = pos[m * 3];
        pos[s * 3 + 1] = pos[m * 3 + 1] - depth;
        pos[s * 3 + 2] = pos[m * 3 + 2];

        for (let a = 0; a < 3; a++) {
          nrm[s * 3 + a] = nrm[m * 3 + a];
          col[s * 3 + a] = col[m * 3 + a];
        }
      }
    });

    g.setAttribute(
      'color',
      new THREE.BufferAttribute(col, 3)
    );

    t.idx = new THREE.BufferAttribute(
      new Uint32Array(Q * Q * 6 + 4 * Q * 6),
      1
    );

    g.setIndex(t.idx);

    const mesh = new THREE.Mesh(
      g,
      (DEBUG_TINT && this.tints[t.src]) || this.mat
    );

    mesh.position.set(t.i * t.size, 0, t.j * t.size);

    return mesh;
  }

  /** Quads of tile t already covered by a finer loaded tile (1 = skip). */
  _mask(t) {
    let m = null;

    for (const u of this.tiles.values()) {
      if (u.l >= t.l) continue;

      const c0 = Math.max(
        0,
        Math.ceil((u.i * u.size - t.i * t.size) / t.cell - 0.5)
      );

      const c1 = Math.min(
        Q - 1,
        Math.floor(((u.i + 1) * u.size - t.i * t.size) / t.cell - 0.5)
      );

      const r0 = Math.max(
        0,
        Math.ceil((u.j * u.size - t.j * t.size) / t.cell - 0.5)
      );

      const r1 = Math.min(
        Q - 1,
        Math.floor(((u.j + 1) * u.size - t.j * t.size) / t.cell - 0.5)
      );

      if (c0 > c1 || r0 > r1) continue;

      m ??= new Uint8Array(Q * Q);

      for (let r = r0; r <= r1; r++) {
        m.fill(1, r * Q + c0, r * Q + c1 + 1);
      }
    }

    return m;
  }

  _reindex(t) {
    const mask = this._mask(t);
    const a = t.idx.array;
    let n = 0;

    for (let r = 0; r < Q; r++) {
      for (let c = 0; c < Q; c++) {
        if (mask && mask[r * Q + c]) continue;

        const v = r * N + c;
        const d = v + N;

        a[n++] = v;
        a[n++] = d;
        a[n++] = v + 1;
        a[n++] = v + 1;
        a[n++] = d;
        a[n++] = d + 1;
      }
    }

    EDGES.forEach((edge, e) => {
      for (let k = 0; k < Q; k++) {
        const p = edge(k);
        const q = edge(k + 1);
        const s = M + e * N + k;

        if (e === 1 || e === 2) {
          a[n++] = p;
          a[n++] = s;
          a[n++] = q;
          a[n++] = q;
          a[n++] = s;
          a[n++] = s + 1;
        } else {
          a[n++] = p;
          a[n++] = q;
          a[n++] = s;
          a[n++] = q;
          a[n++] = s + 1;
          a[n++] = s;
        }
      }
    });

    t.mesh.geometry.setDrawRange(0, n);
    t.idx.needsUpdate = true;
    t.dirty = false;
  }

  _touch(u) {
    // Mark coarser tiles that overlap u for re-indexing.
    for (const t of this.tiles.values()) {
      if (t.l <= u.l) continue;

      const x0 = u.i * u.size;
      const x1 = x0 + u.size;
      const z0 = u.j * u.size;
      const z1 = z0 + u.size;

      if (
        x1 > t.i * t.size &&
        x0 < (t.i + 1) * t.size &&
        z1 > t.j * t.size &&
        z0 < (t.j + 1) * t.size
      ) {
        t.dirty = true;
      }
    }
  }

  _flush() {
    for (const t of this.tiles.values()) {
      if (t.dirty) this._reindex(t);
    }
  }

  _dispose(t) {
    this.group.remove(t.mesh);
    t.mesh.geometry.dispose();
  }

  /** Terrain height (world Y) at x,z from the finest loaded tile. */
  getHeight(x, z) {
    for (let l = 0; l < LEVELS.length; l++) {
      const s = LEVELS[l].size;
      const i = Math.floor(x / s);
      const j = Math.floor(z / s);

      const t = this.tiles.get(`${l}_${i}_${j}`);
      if (!t) continue;

      const fx = (x - i * s) / t.cell;
      const fz = (z - j * s) / t.cell;

      const c = Math.min(Math.floor(fx), N - 2);
      const r = Math.min(Math.floor(fz), N - 2);

      const u = fx - c;
      const v = fz - r;

      const H = t.heights;
      const k = r * N + c;

      return (
        (H[k] * (1 - u) + H[k + 1] * u) * (1 - v) +
        (H[k + N] * (1 - u) + H[k + N + 1] * u) * v
      );
    }

    return undefined;
  }

  /** Index of the finest LOD level loaded at x,z (0 = finest). */
  levelAt(x, z) {
    for (let l = 0; l < LEVELS.length; l++) {
      const s = LEVELS[l].size;

      if (
        this.tiles.has(
          `${l}_${Math.floor(x / s)}_${Math.floor(z / s)}`
        )
      ) {
        return l;
      }
    }

    return undefined;
  }

  getNormal(x, z, e = 1.5) {
    const g = (a, b) => this.getHeight(a, b) ?? 0;

    return new THREE.Vector3(
      g(x - e, z) - g(x + e, z),
      2 * e,
      g(x, z - e) - g(x, z + e)
    ).normalize();
  }

  stats() {
    const avg = this.okMs.length
      ? Math.round(
          this.okMs.reduce((a, b) => a + b) / this.okMs.length
        )
      : 0;

    return (
      `tiles ${this.tiles.size} (baked ${counts.baked}, 10m ${counts.aws}), ` +
      `store: ${storeInfo.status} [${storeInfo.stored}], ` +
      `loading ${this.loading.size}, despiked ${spikeStats.removed}, ` +
      `errors ${this.errors}, avg ${avg}ms` +
      (this.lastError ? ` (last: ${this.lastError})` : '')
    );
  }
}
