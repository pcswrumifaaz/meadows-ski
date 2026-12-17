import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { fetchTile, counts, storeInfo } from "../terrain/TileSource.js";
import { N } from "../terrain/tileGeom.js";
import { CONFIG } from "../core/config.js";

const LEVELS = [
  { size: 256, radius: 384 },
  { size: 512, radius: 768 },
  { size: 1024, radius: 1536 },
  { size: 2048, radius: 3072 },
  { size: 4096, radius: 5200 },
  { size: 8192, radius: 6500 }
];
// Smaller active footprint for integrated GPUs; preserve the baked tile format.
const Q = N - 1, M = N * N, MAX_ACTIVE = 3;
const EDGES = [k => k, k => Q * N + k, k => k * N, k => k * N + Q];
const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Right-handed Babylon scene: reverse the shared grid winding so the terrain's visible side faces the camera from above.
const TOP = new Uint32Array(Q * Q * 6);
for (let r = 0, k = 0; r < Q; r++) for (let c = 0; c < Q; c++) {
  const a = r * N + c, d = a + N;
  TOP.set([a, a + 1, d, a + 1, d + 1, d], k);
  k += 6;
}

function softenHeights(h) {
  const out = h.slice(), weights = [1, 2, 1];
  for (let r = 1; r < N - 1; r++) for (let c = 1; c < N - 1; c++) {
    let sum = 0, total = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const w = weights[dr + 1] * weights[dc + 1];
      sum += h[(r + dr) * N + c + dc] * w;
      total += w;
    }
    const edge = Math.min(r, c, N - 1 - r, N - 1 - c);
    const i = r * N + c;
    out[i] = h[i] + (sum / total - h[i]) * 0.18 * smooth(0, 4, edge);
  }
  h.set(out);
}

export class BabylonTerrain {
  constructor(scene, material) {
    this.scene = scene;
    this.material = material;
    this.tiles = new Map();
    this.loading = new Set();
    this.failed = new Map();
    this.keep = new Set();
    this.errors = 0;
    this.lastError = "";
    this.lastCenter = { x: NaN, z: NaN };
  }

  _wanted(cx, cz, mult) {
    const out = [];
    LEVELS.forEach((level, l) => {
      const radius = level.radius * mult, size = level.size;
      for (let i = Math.floor((cx - radius) / size); i <= Math.floor((cx + radius) / size); i++) {
        for (let j = Math.floor((cz - radius) / size); j <= Math.floor((cz + radius) / size); j++) {
          const dx = Math.max(i * size - cx, 0, cx - (i + 1) * size);
          const dz = Math.max(j * size - cz, 0, cz - (j + 1) * size);
          const d = Math.hypot(dx, dz);
          if (d <= radius) out.push({ l, i, j, d, key: l + "_" + i + "_" + j });
        }
      }
    });
    return out;
  }

  update(cx, cz, force = false) {
    if (!force && Math.hypot(cx - this.lastCenter.x, cz - this.lastCenter.z) < 80) return;
    this.lastCenter = { x: cx, z: cz };
    this.keep = new Set(this._wanted(cx, cz, 1.25).map(t => t.key));

    for (const [key, tile] of this.tiles) {
      if (!this.keep.has(key)) {
        this.tiles.delete(key);
        this._touch(tile);
        tile.mesh.dispose(false, false);
      }
    }
    this._flush();

    const wanted = this._wanted(cx, cz, 1).sort((a, b) => b.l - a.l || a.d - b.d);
    const now = performance.now();
    for (const tile of wanted) {
      if (this.loading.size >= MAX_ACTIVE) break;
      if (this.tiles.has(tile.key) || this.loading.has(tile.key)) continue;
      const fail = this.failed.get(tile.key);
      if (fail && now - fail.time < Math.min(30000, 3000 * Math.pow(2, fail.count - 1))) continue;
      this._load(tile);
    }
  }

  _load(tile) {
    this.loading.add(tile.key);
    fetchTile(tile.l, LEVELS[tile.l].size, tile.i, tile.j).then(heights => {
      this.loading.delete(tile.key);
      this.failed.delete(tile.key);
      if (this.keep.has(tile.key)) this._addTile(tile, heights);
    }).catch(error => {
      this.loading.delete(tile.key);
      this.errors++;
      this.lastError = error && error.message ? error.message : String(error);
      const old = this.failed.get(tile.key);
      this.failed.set(tile.key, { time: performance.now(), count: (old ? old.count : 0) + 1 });
    });
  }

  _addTile(info, heights) {
    const size = LEVELS[info.l].size;
    for (let k = 0; k < heights.length; k++) heights[k] -= CONFIG.origin.elevM;
    softenHeights(heights);
    const tile = { ...info, size, cell: size / Q, heights, src: heights.src || "unknown", dirty: false };
    tile.mesh = this._createMesh(tile);
    this.tiles.set(tile.key, tile);
    this._reindex(tile);
    this._touch(tile);
    this._flush();
  }

  _createMesh(tile) {
    const h = tile.heights, cell = tile.cell;
    const vertexCount = M + 4 * N;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const v = r * N + c;
      positions[v * 3] = c * cell;
      positions[v * 3 + 1] = h[v];
      positions[v * 3 + 2] = r * cell;
      uvs[v * 2] = c * cell / 28;
      uvs[v * 2 + 1] = r * cell / 28;
    }

    const normals = new Float32Array(vertexCount * 3);
    VertexData.ComputeNormals(positions, TOP, normals);
    const colors = new Float32Array(vertexCount * 4);
    // Claude's original slope-based rock classification, ported exactly.
    // Steeper faces blend from snow to rock using the vertex normal's Y component.
    const SNOW = [0.96, 0.97, 0.99], ROCK = [0.36, 0.34, 0.33];
    for (let v = 0; v < M; v++) {
      const rock = smooth(0.28, 0.50, 1 - normals[v * 3 + 1]);
      for (let channel = 0; channel < 3; channel++) {
        colors[v * 4 + channel] = SNOW[channel] + (ROCK[channel] - SNOW[channel]) * rock;
      }
      colors[v * 4 + 3] = 1;
    }

    // Skirts only need to conceal tiny numerical cracks. The previous 4-cell
    // drop made coarse LOD skirts up to 128 m deep, producing enormous dark
    // ribbons across the mountain (especially where coarse tiles meet).
    const skirtDepth = Math.max(2.5, 0.75 * cell);
    EDGES.forEach((edge, e) => {
      for (let k = 0; k < N; k++) {
        const main = edge(k), skirt = M + e * N + k;
        positions[skirt * 3] = positions[main * 3];
        positions[skirt * 3 + 1] = positions[main * 3 + 1] - skirtDepth;
        positions[skirt * 3 + 2] = positions[main * 3 + 2];
        for (let a = 0; a < 3; a++) normals[skirt * 3 + a] = normals[main * 3 + a];
        for (let a = 0; a < 4; a++) colors[skirt * 4 + a] = colors[main * 4 + a];
        uvs[skirt * 2] = uvs[main * 2];
        uvs[skirt * 2 + 1] = uvs[main * 2 + 1];
      }
    });

    const mesh = new Mesh("terrain-" + tile.key, this.scene);
    const data = new VertexData();
    data.positions = positions;
    data.normals = normals;
    data.uvs = uvs;
    data.colors = colors;
    data.indices = TOP;
    data.applyToMesh(mesh, true);
    mesh.material = this.material;
    mesh.useVertexColors = true;
    mesh.position.set(tile.i * tile.size, 0, tile.j * tile.size);
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    tile.vertexCount = vertexCount;
    return mesh;
  }

  _mask(tile) {
    let mask = null;
    for (const finer of this.tiles.values()) {
      if (finer.l >= tile.l) continue;
      const c0 = Math.max(0, Math.ceil((finer.i * finer.size - tile.i * tile.size) / tile.cell - 0.5));
      const c1 = Math.min(Q - 1, Math.floor(((finer.i + 1) * finer.size - tile.i * tile.size) / tile.cell - 0.5));
      const r0 = Math.max(0, Math.ceil((finer.j * finer.size - tile.j * tile.size) / tile.cell - 0.5));
      const r1 = Math.min(Q - 1, Math.floor(((finer.j + 1) * finer.size - tile.j * tile.size) / tile.cell - 0.5));
      if (c0 > c1 || r0 > r1) continue;
      if (!mask) mask = new Uint8Array(Q * Q);
      for (let r = r0; r <= r1; r++) mask.fill(1, r * Q + c0, r * Q + c1 + 1);
    }
    return mask;
  }

  _reindex(tile) {
    const mask = this._mask(tile), indices = [];
    for (let r = 0; r < Q; r++) for (let c = 0; c < Q; c++) {
      if (mask && mask[r * Q + c]) continue;
      const v = r * N + c, d = v + N;
      indices.push(v, v + 1, d, v + 1, d + 1, d);
    }
    EDGES.forEach((edge, e) => {
      for (let k = 0; k < Q; k++) {
        const p = edge(k), q = edge(k + 1), s = M + e * N + k;
        if (e === 1 || e === 2) indices.push(p, s, q, q, s, s + 1);
        else indices.push(p, q, s, q, s + 1, s);
      }
    });
    tile.mesh.setIndices(indices, tile.vertexCount, true);
    tile.dirty = false;
  }

  _touch(changed) {
    for (const tile of this.tiles.values()) {
      if (tile.l <= changed.l) continue;
      const x0 = changed.i * changed.size, x1 = x0 + changed.size;
      const z0 = changed.j * changed.size, z1 = z0 + changed.size;
      if (x1 > tile.i * tile.size && x0 < (tile.i + 1) * tile.size &&
          z1 > tile.j * tile.size && z0 < (tile.j + 1) * tile.size) tile.dirty = true;
    }
  }

  _flush() {
    for (const tile of this.tiles.values()) if (tile.dirty) this._reindex(tile);
  }

  getHeight(x, z) {
    for (let l = 0; l < LEVELS.length; l++) {
      const size = LEVELS[l].size;
      const i = Math.floor(x / size), j = Math.floor(z / size);
      const tile = this.tiles.get(l + "_" + i + "_" + j);
      if (!tile) continue;
      const fx = (x - i * size) / tile.cell, fz = (z - j * size) / tile.cell;
      const c = Math.min(Math.floor(fx), N - 2), r = Math.min(Math.floor(fz), N - 2);
      const u = fx - c, v = fz - r, H = tile.heights, k = r * N + c;
      return (H[k] * (1 - u) + H[k + 1] * u) * (1 - v) +
             (H[k + N] * (1 - u) + H[k + N + 1] * u) * v;
    }
    return undefined;
  }

  levelAt(x, z) {
    for (let l = 0; l < LEVELS.length; l++) {
      const size = LEVELS[l].size;
      if (this.tiles.has(l + "_" + Math.floor(x / size) + "_" + Math.floor(z / size))) return l;
    }
    return undefined;
  }

  debugStats() {
    const byLevel = {};
    let baked = 0, aws = 0;
    for (const tile of this.tiles.values()) {
      byLevel[tile.l] = (byLevel[tile.l] || 0) + 1;
      if (tile.src === "baked") baked++;
      else if (tile.src === "aws") aws++;
    }
    return { activeTiles: this.tiles.size, loadingTiles: this.loading.size, wantedTiles: this.keep.size, tilesByLevel: byLevel, bakedTiles: baked, fallbackTiles: aws, failedTiles: this.failed.size, totalLoadErrors: this.errors, lastError: this.lastError || null, tileStore: storeInfo.status, lastCenter: this.lastCenter };
  }

  stats() {
    let baked = 0, aws = 0;
    for (const tile of this.tiles.values()) {
      if (tile.src === "baked") baked++;
      else if (tile.src === "aws") aws++;
    }
    return this.tiles.size + " tiles · " + baked + " baked / " + aws + " fallback · " +
      this.loading.size + " loading · " + this.errors + " errors" +
      (this.lastError ? " · " + this.lastError : "") + " · source store: " + storeInfo.status;
  }
}

export function createTerrainRenderer(scene, materials) {
  return new BabylonTerrain(scene, materials.snow);
}
