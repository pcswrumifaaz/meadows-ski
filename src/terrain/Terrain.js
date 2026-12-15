// Streaming 3-level terrain. API for other modules: getHeight(x,z), getNormal(x,z), update(cx,cz), stats().
// Coarse tiles have quads removed wherever a finer tile covers them (no overlap), and every tile has a skirt to hide cracks.
import * as THREE from 'three';
import { fetchTile, counts, storeInfo } from './TileSource.js';
import { N, spikeStats } from './tileGeom.js';
import { CONFIG } from '../core/config.js';

export const LEVELS = [   // size must equal 1024 * 2^level (baked grid); cell = size/256
  { size: 1024, radius: 1500  },  //  4 m cells
  { size: 2048, radius: 3500  },  //  8 m cells
  { size: 4096, radius: 7000  },  // 16 m cells
  { size: 8192, radius: 14000 },  // 32 m cells
];
const MAX_ACTIVE = 8, ELEV0 = CONFIG.origin.elevM, Q = N - 1, M = N * N;
const EDGES = [k => k, k => Q * N + k, k => k * N, k => k * N + Q]; // main-grid vertex index along N, S, W, E edges
const SNOW = [0.94, 0.98, 1.08], ROCK = [0.58, 0.70, 0.88];
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const TOP = new Uint32Array(Q * Q * 6); // top-surface-only index, used for normals
for (let r = 0, k = 0; r < Q; r++) for (let c = 0; c < Q; c++) {
  const a = r * N + c, d = a + N; TOP.set([a, d, a + 1, a + 1, d, d + 1], k); k += 6;
}
const TOP_ATTR = new THREE.BufferAttribute(TOP, 1);

// Seamless, subtle snow grain. UVs are measured in world metres, so the texture
// stays the same physical size across terrain tile LODs instead of stretching per tile.
function makeSnowTexture() {
  const size = 256, canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  let seed = 17391;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const noise = new Float32Array(size * size);
  for (let i = 0; i < noise.length; i++) noise[i] = rand();
  // Blend each pixel with its neighbours for fine, natural-looking packed snow variation.
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const n = (noise[i] * 0.48 + noise[y * size + ((x + 1) & 255)] * 0.18 +
      noise[((y + 1) & 255) * size + x] * 0.18 +
      noise[((y + 255) & 255) * size + ((x + 255) & 255)] * 0.16) - 0.5;
    const grain = Math.round(239 + n * 15);
    const p = i * 4;
    image.data[p] = grain - 2;
    image.data[p + 1] = grain;
    image.data[p + 2] = Math.min(255, grain + 5);
    image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1 / 28, 1 / 28);
  texture.anisotropy = 4;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}
const SNOW_TEXTURE = makeSnowTexture();

// Fine, matte snow-grain relief. A separate linear grayscale map keeps the
// surface rough and softly irregular instead of giving it a polished ice coat.
function makeSnowMicroTexture() {
  const size = 256, canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  let seed = 92831;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const noise = new Float32Array(size * size);
  for (let i = 0; i < noise.length; i++) noise[i] = rand();
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const n = noise[i] * 0.5 +
      noise[y * size + ((x + 1) & 255)] * 0.2 +
      noise[((y + 1) & 255) * size + x] * 0.2 +
      noise[((y + 255) & 255) * size + ((x + 255) & 255)] * 0.1;
    const value = Math.round(224 + n * 31);
    const p = i * 4;
    image.data[p] = image.data[p + 1] = image.data[p + 2] = value;
    image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1 / 4, 1 / 4);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  return texture;
}
const SNOW_MICRO_TEXTURE = makeSnowMicroTexture();

const makeTerrainMaterial = (tint = 0xffffff) => {
  const material = new THREE.MeshPhysicalMaterial({
    color: tint,
    map: SNOW_TEXTURE,
    bumpMap: SNOW_MICRO_TEXTURE,
    bumpScale: 0.028,
    roughnessMap: SNOW_MICRO_TEXTURE,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0,
    clearcoat: 0,
    clearcoatRoughness: 1
  });

  // Terrain reuses the cloud renderer's weather field and radiance uniforms.
  // Cloud optical depth along the sun ray attenuates direct terrain light (Beer-Lambert),
  // producing moving cloud shadows without changing the sky or other scene materials.
  material.userData.cloudLighting = null;
  material.onBeforeCompile = shader => {
    const cloud = material.userData.cloudLighting;
    shader.uniforms.tTerrainCloudField = cloud.tField;
    shader.uniforms.uTerrainCloudBoxMin = cloud.uBoxMin;
    shader.uniforms.uTerrainCloudBoxSize = cloud.uBoxSize;
    shader.uniforms.uTerrainCloudShift = cloud.uShift;
    shader.uniforms.uTerrainSunDir = cloud.uSunDir;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      varying vec3 vTerrainWorldPosition;`
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vTerrainWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
      uniform sampler3D tTerrainCloudField;
      uniform vec3 uTerrainCloudBoxMin;
      uniform vec3 uTerrainCloudBoxSize;
      uniform vec3 uTerrainCloudShift;
      uniform vec3 uTerrainSunDir;
      varying vec3 vTerrainWorldPosition;`
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `float terrainCloudOpticalDepth = 0.0;
      for (int i = 0; i < 6; i++) {
        float rayDistance = 350.0 + float(i) * 450.0;
        vec3 cloudSampleWorld = vTerrainWorldPosition + uTerrainSunDir * rayDistance;
        vec3 cloudUv = (cloudSampleWorld - uTerrainCloudShift - uTerrainCloudBoxMin) / uTerrainCloudBoxSize;
        float insideCloudField =
          step(0.0, cloudUv.x) * step(cloudUv.x, 1.0) *
          step(0.0, cloudUv.y) * step(cloudUv.y, 1.0) *
          step(0.0, cloudUv.z) * step(cloudUv.z, 1.0);
        float cloudWater = texture(tTerrainCloudField, clamp(cloudUv, 0.0, 1.0)).r * 2.55;
        terrainCloudOpticalDepth += cloudWater * 0.1875 * 450.0 * insideCloudField;
      }
      float terrainSunTransmittance = exp(-terrainCloudOpticalDepth);
      float terrainCloudLight = mix(0.12, 1.0, terrainSunTransmittance);
      #include <lights_fragment_end>
      reflectedLight.directDiffuse *= 2.5 * terrainCloudLight;
      reflectedLight.directSpecular *= 1.25 * terrainCloudLight;
      reflectedLight.indirectDiffuse *= 0.32;
      reflectedLight.indirectSpecular *= 0.55;`
    );
  };
  material.customProgramCacheKey = () => 'terrain-cloud-shadow-lighting-v2';
  return material;
};

export class Terrain {
  constructor(scene) {
    this.group = new THREE.Group(); scene.add(this.group);
    this.mat = makeTerrainMaterial(); // front faces only: skirts must face outward
    this.tiles = new Map(); this.loading = new Set(); this.failed = new Map();
    this.keep = new Set(); this.okMs = []; this.errors = 0; this.lastError = ''; this.onTileLoaded = null;
  }

  setCloudLighting(weatherUniforms) {
    this.mat.userData.cloudLighting = weatherUniforms;
    this.mat.needsUpdate = true;
  }

  _wanted(cx, cz, mult) {
    const out = [];
    LEVELS.forEach((L, l) => {
      const R = L.radius * mult, s = L.size;
      for (let i = Math.floor((cx - R) / s); i <= Math.floor((cx + R) / s); i++)
        for (let j = Math.floor((cz - R) / s); j <= Math.floor((cz + R) / s); j++) {
          const dx = Math.max(i * s - cx, 0, cx - (i + 1) * s), dz = Math.max(j * s - cz, 0, cz - (j + 1) * s);
          const d = Math.hypot(dx, dz);
          if (d <= R) out.push({ l, i, j, d, key: `${l}_${i}_${j}` });
        }
    });
    return out;
  }

  update(cx, cz) {
    this.keep = new Set(this._wanted(cx, cz, 1.25).map(t => t.key));
    for (const [k, t] of this.tiles) if (!this.keep.has(k)) { this.tiles.delete(k); this._touch(t); this._dispose(t); }
    this._flush();
    // Coarse levels first so the whole mountain appears with no holes, then fine detail fills in.
    const want = this._wanted(cx, cz, 1).sort((a, b) => b.l - a.l || a.d - b.d);
    const now = performance.now();
    for (const t of want) {
      if (this.loading.size >= MAX_ACTIVE) break;
      if (this.tiles.has(t.key) || this.loading.has(t.key)) continue;
      const f = this.failed.get(t.key); // exponential backoff: 3 s, 6 s, 12 s ... max 30 s
      if (f && now - f.t < Math.min(30000, 3000 * 2 ** (f.n - 1))) continue;
      this._load(t);
    }
  }

  _load(t) {
    this.loading.add(t.key);
    const t0 = performance.now();
    fetchTile(t.l, LEVELS[t.l].size, t.i, t.j).then(h => {
      this.loading.delete(t.key); this.failed.delete(t.key);
      this.okMs.push(performance.now() - t0); if (this.okMs.length > 20) this.okMs.shift();
      if (this.keep.has(t.key)) this._addTile(t, h);
    }).catch(e => {
      this.loading.delete(t.key); this.errors++;
      this.lastError = `L${t.l} after ${Math.round(performance.now() - t0)}ms: ${e.message}`;
      this.failed.set(t.key, { t: performance.now(), n: (this.failed.get(t.key)?.n || 0) + 1 });
    });
  }

  _addTile(t, h) {
    const size = LEVELS[t.l].size;
    for (let k = 0; k < h.length; k++) h[k] -= ELEV0; // store as world Y
    const tile = { ...t, size, cell: size / Q, heights: h, dirty: false, src: h.src };
    tile.mesh = this._mesh(tile);
    this.tiles.set(t.key, tile); this.group.add(tile.mesh);
    this._reindex(tile); this._touch(tile); this._flush();
    this.onTileLoaded?.(tile);
  }

  _mesh(t) {
    const { heights: h, cell } = t, pos = new Float32Array((M + 4 * N) * 3);
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const k = (r * N + c) * 3; pos[k] = c * cell; pos[k + 1] = h[r * N + c]; pos[k + 2] = r * cell;
    }
    const uv = new Float32Array((M + 4 * N) * 2);
    for (let r = 0; r < N; r++) for (let col = 0; col < N; col++) {
      const v = r * N + col;
      uv[v * 2] = col * cell;
      uv[v * 2 + 1] = r * cell;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(TOP_ATTR);
    g.computeVertexNormals(); // indexed shared vertices give smooth shading without changing elevation detail
    const nrm = g.attributes.normal.array, col = new Float32Array((M + 4 * N) * 3);
    for (let v = 0; v < M; v++) {
      const m = smooth(0.28, 0.5, 1 - nrm[v * 3 + 1]);
      for (let a = 0; a < 3; a++) col[v * 3 + a] = SNOW[a] + (ROCK[a] - SNOW[a]) * m;
    }
    const depth = Math.max(10, 4 * cell);
    EDGES.forEach((edge, e) => {
      for (let k = 0; k < N; k++) {
        const m = edge(k), s = M + e * N + k;
        pos[s * 3] = pos[m * 3]; pos[s * 3 + 1] = pos[m * 3 + 1] - depth; pos[s * 3 + 2] = pos[m * 3 + 2];
        for (let a = 0; a < 3; a++) { nrm[s * 3 + a] = nrm[m * 3 + a]; col[s * 3 + a] = col[m * 3 + a]; }
        uv[s * 2] = uv[m * 2]; uv[s * 2 + 1] = uv[m * 2 + 1];
      }
    });
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    t.idx = new THREE.BufferAttribute(new Uint32Array(Q * Q * 6 + 4 * Q * 6), 1);
    g.setIndex(t.idx);
    const mesh = new THREE.Mesh(g, this.mat);
    mesh.receiveShadow = true;
    mesh.position.set(t.i * t.size, 0, t.j * t.size);
    return mesh;
  }

  /** Quads of tile t already covered by a finer loaded tile (1 = skip). Tile edges align to coarse cells exactly. */
  _mask(t) {
    let m = null;
    for (const u of this.tiles.values()) {
      if (u.l >= t.l) continue;
      const c0 = Math.max(0, Math.ceil((u.i * u.size - t.i * t.size) / t.cell - 0.5));
      const c1 = Math.min(Q - 1, Math.floor(((u.i + 1) * u.size - t.i * t.size) / t.cell - 0.5));
      const r0 = Math.max(0, Math.ceil((u.j * u.size - t.j * t.size) / t.cell - 0.5));
      const r1 = Math.min(Q - 1, Math.floor(((u.j + 1) * u.size - t.j * t.size) / t.cell - 0.5));
      if (c0 > c1 || r0 > r1) continue;
      m ??= new Uint8Array(Q * Q);
      for (let r = r0; r <= r1; r++) m.fill(1, r * Q + c0, r * Q + c1 + 1);
    }
    return m;
  }

  _reindex(t) {
    const mask = this._mask(t), a = t.idx.array; let n = 0;
    for (let r = 0; r < Q; r++) for (let c = 0; c < Q; c++) {
      if (mask && mask[r * Q + c]) continue;
      const v = r * N + c, d = v + N;
      a[n++] = v; a[n++] = d; a[n++] = v + 1; a[n++] = v + 1; a[n++] = d; a[n++] = d + 1;
    }
    EDGES.forEach((edge, e) => {
      for (let k = 0; k < Q; k++) {
        const p = edge(k), q = edge(k + 1), s = M + e * N + k;
        if (e === 1 || e === 2) { a[n++] = p; a[n++] = s; a[n++] = q; a[n++] = q; a[n++] = s; a[n++] = s + 1; } // S and W edges: flip winding so every skirt faces outward
        else { a[n++] = p; a[n++] = q; a[n++] = s; a[n++] = q; a[n++] = s + 1; a[n++] = s; }
      }
    });
    t.mesh.geometry.setDrawRange(0, n);
    t.idx.needsUpdate = true; t.dirty = false;
  }

  _touch(u) { // mark coarser tiles that overlap u for re-indexing
    for (const t of this.tiles.values()) {
      if (t.l <= u.l) continue;
      const x0 = u.i * u.size, x1 = x0 + u.size, z0 = u.j * u.size, z1 = z0 + u.size;
      if (x1 > t.i * t.size && x0 < (t.i + 1) * t.size && z1 > t.j * t.size && z0 < (t.j + 1) * t.size) t.dirty = true;
    }
  }
  _flush() { for (const t of this.tiles.values()) if (t.dirty) this._reindex(t); }
  _dispose(t) { this.group.remove(t.mesh); t.mesh.geometry.dispose(); }

  /** Terrain height (world Y) at x,z from the finest loaded tile, or undefined if nothing is loaded there. */
  getHeight(x, z) {
    for (let l = 0; l < LEVELS.length; l++) {
      const s = LEVELS[l].size, i = Math.floor(x / s), j = Math.floor(z / s);
      const t = this.tiles.get(`${l}_${i}_${j}`); if (!t) continue;
      const fx = (x - i * s) / t.cell, fz = (z - j * s) / t.cell;
      const c = Math.min(Math.floor(fx), N - 2), r = Math.min(Math.floor(fz), N - 2);
      const u = fx - c, v = fz - r, H = t.heights, k = r * N + c;
      return (H[k] * (1 - u) + H[k + 1] * u) * (1 - v) + (H[k + N] * (1 - u) + H[k + N + 1] * u) * v;
    }
    return undefined;
  }

  /** Index of the finest LOD level loaded at x,z (0 = finest), or undefined. */
  levelAt(x, z) {
    for (let l = 0; l < LEVELS.length; l++) {
      const s = LEVELS[l].size;
      if (this.tiles.has(`${l}_${Math.floor(x / s)}_${Math.floor(z / s)}`)) return l;
    }
    return undefined;
  }

  getNormal(x, z, e = 1.5) {
    const g = (a, b) => this.getHeight(a, b) ?? 0;
    return new THREE.Vector3(g(x - e, z) - g(x + e, z), 2 * e, g(x, z - e) - g(x, z + e)).normalize();
  }

  stats() {
    const avg = this.okMs.length ? Math.round(this.okMs.reduce((a, b) => a + b) / this.okMs.length) : 0;
    return `tiles ${this.tiles.size} (baked ${counts.baked}, 10m ${counts.aws}), store: ${storeInfo.status} [${storeInfo.stored}], loading ${this.loading.size}, despiked ${spikeStats.removed}, errors ${this.errors}, avg ${avg}ms` + (this.lastError ? ` (last: ${this.lastError})` : '');
  }
}
