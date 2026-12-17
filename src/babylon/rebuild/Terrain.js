import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { fetchTile } from "../../terrain/TileSource.js";
import { N } from "../../terrain/tileGeom.js";
import { CONFIG } from "../../core/config.js";

const LEVEL = 2;
const TILE_SIZE = 1024;
const STEP = 2;
const SAMPLES = (N - 1) / STEP + 1;
const CELLS = SAMPLES - 1;
const MAX_LOADING = 2;

export class WorldTerrain {
  constructor(scene) {
    this.scene = scene;
    this.tiles = new Map();
    this.loading = new Map();
    this.failed = new Map();
    this.wanted = new Set();
    this.material = new StandardMaterial("plain-snow", scene);
    this.material.diffuseColor = new Color3(0.94, 0.96, 0.98);
    this.material.specularColor = Color3.Black();
    this.material.backFaceCulling = false;
    this.lastCenter = "";
    this.lastError = "";
  }

  update(x, z) {
    const cx = Math.floor(x / TILE_SIZE);
    const cz = Math.floor(z / TILE_SIZE);
    const center = cx + ":" + cz;
    if (center === this.lastCenter && this.wanted.size) {
      this._pump();
      return;
    }
    this.lastCenter = center;

    const candidates = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const i = cx + dx, j = cz + dz;
      const key = i + ":" + j;
      const px = (i + 0.5) * TILE_SIZE - x;
      const pz = (j + 0.5) * TILE_SIZE - z;
      candidates.push({ i, j, key, distance: px * px + pz * pz });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    this.wanted = new Set(candidates.map(t => t.key));

    for (const [key, tile] of this.tiles) {
      if (!this.wanted.has(key)) {
        tile.mesh.dispose(false, false);
        this.tiles.delete(key);
      }
    }
    this._pump(candidates);
  }

  _pump(candidates = null) {
    const list = candidates || [...this.wanted].map(key => {
      const [i, j] = key.split(":").map(Number);
      return { i, j, key };
    });
    for (const item of list) {
      if (this.loading.size >= MAX_LOADING) break;
      if (this.tiles.has(item.key) || this.loading.has(item.key)) continue;
      const failedAt = this.failed.get(item.key) || 0;
      if (performance.now() - failedAt < 5000) continue;
      this._load(item);
    }
  }

  _load(item) {
    const request = fetchTile(LEVEL, TILE_SIZE, item.i, item.j)
      .then(heights => {
        if (!this.wanted.has(item.key)) return;
        const mesh = this._makeMesh(item, heights);
        this.tiles.set(item.key, { ...item, heights, mesh });
        this.failed.delete(item.key);
      })
      .catch(error => {
        this.lastError = error?.message || String(error);
        this.failed.set(item.key, performance.now());
        console.error("Terrain tile failed:", item.key, error);
      })
      .finally(() => {
        this.loading.delete(item.key);
        this._pump();
      });
    this.loading.set(item.key, request);
  }

  _makeMesh(item, source) {
    const positions = new Float32Array(SAMPLES * SAMPLES * 3);
    const indices = new Uint32Array(CELLS * CELLS * 6);
    const heights = new Float32Array(SAMPLES * SAMPLES);
    for (let r = 0; r < SAMPLES; r++) {
      for (let c = 0; c < SAMPLES; c++) {
        const h = source[(r * STEP) * N + c * STEP] - CONFIG.origin.elevM;
        const v = r * SAMPLES + c;
        heights[v] = h;
        positions[v * 3] = c * (TILE_SIZE / CELLS);
        positions[v * 3 + 1] = h;
        positions[v * 3 + 2] = r * (TILE_SIZE / CELLS);
      }
    }
    let k = 0;
    for (let r = 0; r < CELLS; r++) for (let c = 0; c < CELLS; c++) {
      const a = r * SAMPLES + c, b = a + SAMPLES;
      // Upward-facing winding for the right-handed world axes.
      indices.set([a, b, a + 1, a + 1, b, b + 1], k);
      k += 6;
    }
    const normals = new Float32Array(positions.length);
    VertexData.ComputeNormals(positions, indices, normals);
    const data = new VertexData();
    data.positions = positions;
    data.indices = indices;
    data.normals = normals;

    const mesh = new Mesh("terrain-" + item.key, this.scene);
    data.applyToMesh(mesh, true);
    mesh.position.set(item.i * TILE_SIZE, 0, item.j * TILE_SIZE);
    mesh.material = this.material;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  getHeight(x, z) {
    const i = Math.floor(x / TILE_SIZE), j = Math.floor(z / TILE_SIZE);
    const tile = this.tiles.get(i + ":" + j);
    if (!tile) return undefined;
    const cell = TILE_SIZE / CELLS;
    const fx = Math.max(0, Math.min(CELLS - 1e-5, (x - i * TILE_SIZE) / cell));
    const fz = Math.max(0, Math.min(CELLS - 1e-5, (z - j * TILE_SIZE) / cell));
    const c = Math.floor(fx), r = Math.floor(fz);
    const u = fx - c, v = fz - r, h = tile.heights, a = r * SAMPLES + c;
    return (h[a] * (1 - u) + h[a + 1] * u) * (1 - v) +
      (h[a + SAMPLES] * (1 - u) + h[a + SAMPLES + 1] * u) * v;
  }

  stats() {
    return this.tiles.size + " terrain tiles · " + this.loading.size + " loading" +
      (this.lastError ? " · " + this.lastError : "");
  }
}
