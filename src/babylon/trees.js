import "@babylonjs/loaders/glTF";
import { SceneLoader } from "@babylonjs/core/Loading/sceneLoader";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Axis } from "@babylonjs/core/Maths/math.axis";

const ORIGIN = { lat: 45.3318, lon: -121.6650 };
const LOD_FILES = [
  "assets/meadows_trees_lod0.glb",
  "assets/meadows_trees_lod1.glb",
  "assets/meadows_trees_lod2.glb",
  "assets/meadows_trees_lod3.glb"
];
const LOD_LIMITS = [115, 280, 650, Infinity];
const CACHE_KEY = "meadows-osm-natural-wood-v7-38m-grid";
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash = (a, b, c = 0) => {
  let x = (Math.imul(Math.floor(a * 1000), 73856093) ^
    Math.imul(Math.floor(b * 1000), 19349663) ^ Math.imul(c + 1, 83492791)) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return x / 4294967296;
};
const parseHeight = tags => {
  const value = Number.parseFloat(String(tags?.height || "").replace(",", "."));
  return Number.isFinite(value) ? clamp(value, 3, 42) : null;
};
const toLocal = (lat, lon) => ({
  x: (lon - ORIGIN.lon) * 111320 * Math.cos(ORIGIN.lat * Math.PI / 180),
  z: -(lat - ORIGIN.lat) * 110540
});
const insidePolygon = (lat, lon, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > lat) !== (b.lat > lat) &&
        lon < (b.lon - a.lon) * (lat - a.lat) / ((b.lat - a.lat) || 1e-12) + a.lon) inside = !inside;
  }
  return inside;
};
const insideWoodland = (lat, lon, polygon) =>
  insidePolygon(lat, lon, polygon.outer) && !polygon.inners.some(ring => insidePolygon(lat, lon, ring));
const stitchRings = members => {
  const remaining = members.filter(m => Array.isArray(m.geometry) && m.geometry.length >= 2)
    .map(m => ({ role: m.role || "outer", line: m.geometry.map(p => ({ lat: p.lat, lon: p.lon })) }));
  const rings = { outer: [], inner: [] };
  for (const role of ["outer", "inner"]) {
    const parts = remaining.filter(m => m.role === role).map(m => m.line);
    while (parts.length) {
      const ring = parts.shift();
      let joined = true;
      while (joined && parts.length && (Math.abs(ring[0].lat - ring[ring.length - 1].lat) > 1e-7 || Math.abs(ring[0].lon - ring[ring.length - 1].lon) > 1e-7)) {
        joined = false;
        const end = ring[ring.length - 1], start = ring[0];
        const index = parts.findIndex(line => {
          const a = line[0], b = line[line.length - 1];
          return (Math.abs(end.lat-a.lat)<1e-7 && Math.abs(end.lon-a.lon)<1e-7) || (Math.abs(end.lat-b.lat)<1e-7 && Math.abs(end.lon-b.lon)<1e-7) ||
            (Math.abs(start.lat-a.lat)<1e-7 && Math.abs(start.lon-a.lon)<1e-7) || (Math.abs(start.lat-b.lat)<1e-7 && Math.abs(start.lon-b.lon)<1e-7);
        });
        if (index < 0) break;
        const line = parts.splice(index, 1)[0];
        const eq = (a,b) => Math.abs(a.lat-b.lat)<1e-7 && Math.abs(a.lon-b.lon)<1e-7;
        if (eq(end, line[0])) ring.push(...line.slice(1));
        else if (eq(end, line[line.length-1])) ring.push(...line.reverse().slice(1));
        else if (eq(start, line[line.length-1])) ring.unshift(...line.slice(0,-1));
        else if (eq(start, line[0])) ring.unshift(...line.reverse().slice(0,-1));
        joined = true;
      }
      if (ring.length >= 4 && Math.abs(ring[0].lat-ring[ring.length-1].lat)<1e-7 && Math.abs(ring[0].lon-ring[ring.length-1].lon)<1e-7) rings[role].push(ring);
    }
  }
  return rings;
};
const bboxFor = () => {
  const dLat = 0.042, dLon = dLat / Math.cos(ORIGIN.lat * Math.PI / 180);
  return { south: ORIGIN.lat - dLat, west: ORIGIN.lon - dLon, north: ORIGIN.lat + dLat, east: ORIGIN.lon + dLon };
};
export async function fetchOsm() {
  const box = bboxFor();
  const key = `${box.south.toFixed(4)},${box.west.toFixed(4)},${box.north.toFixed(4)},${box.east.toFixed(4)}`;
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (cached?.key === key && Array.isArray(cached.points) && Date.now() - cached.saved < CACHE_MAX_AGE) {
      return { points: cached.points, source: "local OSM cache" };
    }

    // Migrate the previous one-point-per-woodland cache immediately. Do not
    // make startup wait for another Overpass request just because the cache
    // format/version changed.
    const legacy = JSON.parse(localStorage.getItem("meadows-osm-natural-wood-v6-one-tree-per-area") || "null");
    if (legacy?.key === key && Array.isArray(legacy.points) && legacy.points.length) {
      const expanded = [];
      const offsets = [
        [-7, -7], [0, -7], [7, -7],
        [-7, 0], [0, 0], [7, 0],
        [-7, 7], [0, 7], [7, 7]
      ];
      for (let i = 0; i < legacy.points.length; i++) {
        const point = legacy.points[i];
        for (let j = 0; j < offsets.length; j++) {
          const [ox, oz] = offsets[j];
          const jitterX = (hash(point.x, point.z, j + 21) - 0.5) * 3;
          const jitterZ = (hash(point.z, point.x, j + 41) - 0.5) * 3;
          expanded.push({
            x: point.x + ox + jitterX,
            z: point.z + oz + jitterZ,
            h: (point.h || 18) * (0.9 + hash(point.x, point.z, j + 61) * 0.2)
          });
        }
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify({ key, saved: Date.now(), points: expanded }));
      return { points: expanded, source: "migrated local woodland cache" };
    }
  } catch {}
  const query = `[out:json][timeout:50];(way["natural"="wood"](${box.south},${box.west},${box.north},${box.east});relation["natural"="wood"](${box.south},${box.west},${box.north},${box.east}););out body geom;`;
  let data, lastError;
  for (const endpoint of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(60000)
      });
      if (!response.ok) throw new Error("Overpass HTTP " + response.status);
      data = await response.json();
      break;
    } catch (error) { lastError = error; }
  }
  if (!data) throw lastError || new Error("OpenStreetMap query failed");

  const polygons = [];
  for (const element of data.elements || []) {
    const tags = element.tags || {};
    if (tags.natural !== "wood") continue;
    if (element.type === "way" && Array.isArray(element.geometry)) {
      const line = element.geometry;
      if (line.length >= 4) {
        const first = line[0], last = line[line.length - 1];
        if (Math.abs(first.lat-last.lat)<1e-7 && Math.abs(first.lon-last.lon)<1e-7) {
          polygons.push({ outer: line, inners: [] });
        }
      }
    } else if (element.type === "relation" && Array.isArray(element.members)) {
      const rings = stitchRings(element.members.filter(member => member.type === "way"));
      for (const outer of rings.outer) polygons.push({ outer, inners: rings.inner });
    }
  }

  // Populate mapped woodland polygons with a deterministic grid of tree positions.
  // 38 m spacing gives forest coverage while the global cap protects browser performance.
  const points = [];
  const spacing = 38;
  const latStep = spacing / 110540;
  const lonStep = spacing / (111320 * Math.cos(ORIGIN.lat * Math.PI / 180));
  const MAX_TREES = 6000;

  for (let pi = 0; pi < polygons.length && points.length < MAX_TREES; pi++) {
    const polygon = polygons[pi];
    const ring = polygon.outer;
    const vertices = ring.length > 1 ? ring.slice(0, -1) : ring;
    if (!vertices.length) continue;

    let minLat = Infinity, maxLat = -Infinity;
    let minLon = Infinity, maxLon = -Infinity;
    for (const p of vertices) {
      minLat = Math.min(minLat, p.lat);
      maxLat = Math.max(maxLat, p.lat);
      minLon = Math.min(minLon, p.lon);
      maxLon = Math.max(maxLon, p.lon);
    }

    const rowOffset = hash(pi, 11, 3) * latStep;
    const colOffset = hash(pi, 19, 5) * lonStep;
    let polygonCount = 0;
    for (let lat = minLat + rowOffset + latStep * 0.5;
      lat < maxLat && points.length < MAX_TREES; lat += latStep) {
      for (let lon = minLon + colOffset + lonStep * 0.5;
        lon < maxLon && points.length < MAX_TREES; lon += lonStep) {
        const jitterLat = (hash(lat, lon, pi) - 0.5) * latStep * 0.45;
        const jitterLon = (hash(lon, lat, pi + 1) - 0.5) * lonStep * 0.45;
        const candidate = { lat: lat + jitterLat, lon: lon + jitterLon };
        if (!insideWoodland(candidate.lat, candidate.lon, polygon)) continue;
        const local = toLocal(candidate.lat, candidate.lon);
        points.push({
          x: local.x,
          z: local.z,
          h: 12 + hash(local.x, local.z, pi) * 14
        });
        polygonCount++;
      }
    }

    // Retain one tree in tiny woodland polygons smaller than a grid cell.
    if (!polygonCount && points.length < MAX_TREES) {
      const lat = (minLat + maxLat) * 0.5;
      const lon = (minLon + maxLon) * 0.5;
      if (insideWoodland(lat, lon, polygon)) {
        const local = toLocal(lat, lon);
        points.push({ x: local.x, z: local.z, h: 12 + hash(local.x, local.z, pi) * 14 });
      }
    }
  }

  const unique = points;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ key, saved: Date.now(), points: unique })); } catch {}
  return { points: unique, source: "OpenStreetMap natural=wood" };
}

export class OsmTreeField {
  constructor(scene, terrain, camera, { base = "./" } = {}) {
    this.scene = scene;
    this.terrain = terrain;
    this.camera = camera;
    this.base = base;
    this.points = [];
    this.lods = [];
    this.ready = false;
    this.message = "Waiting for OpenStreetMap…";
    this.lastBuild = 0;
    this.lastCamera = new Vector3(Number.NaN, Number.NaN, Number.NaN);
    this.sourceName = "not loaded";
    this.rendered = 0;
    this._loadPromise = null;
    this.batchMeshes = [];
    this.pendingChunks = [];
    this.lastBatchBuild = 0;
  }

  async _loadModels() {
    for (let level = 0; level < LOD_FILES.length; level++) {
      // Pass the asset directory as rootUrl and the GLB path as sceneFilename.
      // Keeping these separate avoids Safari URL parsing failures from an empty root URL.
      const imported = await SceneLoader.ImportMeshAsync(null, this.base, LOD_FILES[level], this.scene);
      const meshes = imported.meshes.filter(mesh => mesh.getTotalVertices?.() > 0);
      if (!meshes.length) throw new Error("No renderable tree meshes in " + LOD_FILES[level]);

      // A tree GLB can contain separate trunk, branch and foliage meshes.
      // Merge those pieces into one renderable tree, retaining their materials,
      // so each thin instance places a complete tree rather than one loose part.
      const tree = meshes.length === 1
        ? meshes[0]
        : Mesh.MergeMeshes(meshes, true, true, undefined, false, true);
      if (!tree || tree.getTotalVertices?.() === 0) {
        throw new Error("Could not combine tree parts in " + LOD_FILES[level]);
      }
      tree.name = "tree-lod" + level;
      tree.isPickable = false;
      tree.alwaysSelectAsActiveMesh = true;
      tree.position.set(0, 0, 0);
      tree.rotationQuaternion = Quaternion.Identity();
      tree.scaling.set(1, 1, 1);
      tree.thinInstanceCount = 0;
      this.lods.push([tree]);
    }

    // Match base material colors across LODs to avoid visible color popping.
    const referenceMaterial = this.lods[3]?.[0]?.material;
    const referenceSlots = referenceMaterial?.subMaterials || (referenceMaterial ? [referenceMaterial] : []);
    for (let level = 0; level < 3; level++) {
      const material = this.lods[level]?.[0]?.material;
      const slots = material?.subMaterials || (material ? [material] : []);
      for (let i = 0; i < Math.min(slots.length, referenceSlots.length); i++) {
        const target = slots[i], reference = referenceSlots[i];
        if (target.albedoColor && reference.albedoColor) target.albedoColor.copyFrom(reference.albedoColor);
        if (target.diffuseColor && reference.diffuseColor) target.diffuseColor.copyFrom(reference.diffuseColor);
        if (target.specularColor && reference.specularColor) target.specularColor.copyFrom(reference.specularColor);
        if ("roughness" in target && "roughness" in reference) target.roughness = reference.roughness;
        if ("metallic" in target && "metallic" in reference) target.metallic = reference.metallic;
      }
    }
  }

  _yieldFrame() {
    return new Promise(resolve => requestAnimationFrame(() => resolve()));
  }

  _treeMatrix(point, lod) {
    const source = this.lods[lod]?.[0];
    if (!source) return null;
    const y = this.terrain.getHeight(point.x, point.z);
    if (y === undefined) return null;
    const bounds = source.getBoundingInfo().boundingBox;
    const modelHeight = Math.max(0.001, bounds.maximum.y - bounds.minimum.y);
    const desiredHeight = point.h * (0.88 + hash(point.x, point.z, 17) * 0.24);
    const scale = desiredHeight / modelHeight;
    const angle = hash(point.x, point.z, 31) * Math.PI * 2;
    return Matrix.Compose(
      new Vector3(scale, scale, scale),
      Quaternion.RotationAxis(Axis.Y, angle),
      new Vector3(point.x, y - bounds.minimum.y * scale, point.z)
    );
  }

  _makeBatchMesh(points, lod, name) {
    const source = this.lods[lod]?.[0];
    if (!source) return { mesh: null, missing: points };
    const matrices = [];
    const missing = [];
    for (const point of points) {
      const y = this.terrain.getHeight(point.x, point.z);
      if (y === undefined) {
        missing.push(point);
        continue;
      }
      const matrix = this._treeMatrix(point, lod);
      if (matrix) matrices.push(...matrix.m);
    }
    if (!matrices.length) return { mesh: null, missing };
    const mesh = source.clone(name, null, true);
    if (!mesh) return { mesh: null, missing: points };
    mesh.name = name;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.setEnabled(true);
    mesh.thinInstanceSetBuffer("matrix", new Float32Array(matrices), 16, true);
    return { mesh, missing };
  }

  async load() {
    if (this._loadPromise) return this._loadPromise;
    this._loadPromise = (async () => {
      this.message = "Loading tree models for OSM woodland…";
      await this._loadModels();

      // Keep the source meshes hidden. Every visible batch is created directly
      // at its final distance LOD; there is no low-detail forest replacement pass.
      for (const models of this.lods) for (const mesh of models) mesh.setEnabled(false);

      this.message = "Querying OpenStreetMap woodland…";
      const result = await fetchOsm();
      this.points = result.points;
      this.sourceName = result.source;

      // Partition positions once, but do not discard trees whose terrain tile
      // has not arrived yet. Terrain streaming is asynchronous and the forest
      // must retry those positions as the player moves and new tiles appear.
      const chunkSize = 128;
      const chunks = new Map();
      for (const point of this.points) {
        const cx = Math.floor(point.x / chunkSize);
        const cz = Math.floor(point.z / chunkSize);
        const key = cx + ":" + cz;
        let chunk = chunks.get(key);
        if (!chunk) {
          chunk = { cx, cz, points: [], nextAttempt: 0 };
          chunks.set(key, chunk);
        }
        chunk.points.push(point);
      }
      this.pendingChunks = [...chunks.values()];
      this.message = `OSM positions ready · ${this.points.length.toLocaleString()} trees · waiting for terrain tiles`;

      this.ready = true;
      this.message = `OSM woodland positions ready · ${this.sourceName} · waiting for terrain coverage`;
      return { message: this.message, engine: "Babylon.js" };
    })();
    return this._loadPromise;
  }

  _rebuild() {
    // Forest batches are built progressively during load; never perform a full
    // synchronous rebuild from the render loop.
  }

  update(now, lastCameraMove) {
    if (!this.ready || !this.pendingChunks?.length || now - this.lastBatchBuild < 100) return;
    const x = this.camera.position.x, z = this.camera.position.z;
    const maxDistance = 2450;
    let bestIndex = -1, bestDistance = Infinity;
    for (let i = 0; i < this.pendingChunks.length; i++) {
      const batch = this.pendingChunks[i];
      if (batch.nextAttempt > now) continue;
      const dx = (batch.cx + 0.5) * 128 - x;
      const dz = (batch.cz + 0.5) * 128 - z;
      const distance = dx * dx + dz * dz;
      if (distance < maxDistance * maxDistance && distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) return;

    const batch = this.pendingChunks.splice(bestIndex, 1)[0];
    const byLod = [[], [], [], []];
    for (const point of batch.points) {
      const distance = Math.hypot(point.x - x, point.z - z);
      const lod = distance < LOD_LIMITS[0] ? 0 : distance < LOD_LIMITS[1] ? 1 : distance < LOD_LIMITS[2] ? 2 : 3;
      byLod[lod].push(point);
    }

    const missing = [];
    const meshes = [];
    for (let lod = 0; lod < 4; lod++) {
      if (!byLod[lod].length) continue;
      const result = this._makeBatchMesh(byLod[lod], lod,
        `forest-c${batch.cx}-${batch.cz}-lod${lod}-${this.batchMeshes.length}`);
      if (result.mesh) {
        meshes.push(result.mesh);
        this.rendered += result.mesh.thinInstanceCount;
      }
      missing.push(...result.missing);
    }
    if (meshes.length) this.batchMeshes.push({ cx: batch.cx, cz: batch.cz, meshes });
    if (missing.length) {
      batch.points = missing;
      batch.nextAttempt = now + 1200;
      this.pendingChunks.push(batch);
    }
    this.lastBatchBuild = now;
    this.message = `Building OSM forest · ${this.rendered.toLocaleString()} placed · ${this.pendingChunks.length.toLocaleString()} batches waiting for terrain`;
  }

  debugStats() {
    return { ready: this.ready, status: this.message, source: this.sourceName, osmTreePositions: this.points.length, placedInstances: this.rendered, pendingChunks: this.pendingChunks?.length || 0, builtChunks: this.batchMeshes.length, loadedModelLODs: this.lods.length, lastBatchBuildAgeMs: this.lastBatchBuild ? Math.round(performance.now() - this.lastBatchBuild) : null };
  }

  stats() {
    return this.ready
      ? `OSM trees ${this.rendered.toLocaleString()} placed · ${this.pendingChunks?.length || 0} batches waiting · 4 GLB LODs · ${this.sourceName}`
      : this.message;
  }
}

export function createTreeSystem(scene, terrain, camera) {
  return new OsmTreeField(scene, terrain, camera, {
    base: import.meta.env.BASE_URL || "./"
  });
}
