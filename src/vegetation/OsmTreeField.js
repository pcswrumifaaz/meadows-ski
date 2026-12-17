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
const CACHE_KEY = "meadows-osm-trees-v4";
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_TREES = 650000;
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
async function fetchOsm() {
  const box = bboxFor();
  const key = `${box.south.toFixed(4)},${box.west.toFixed(4)},${box.north.toFixed(4)},${box.east.toFixed(4)}`;
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (cached?.key === key && Date.now() - cached.saved < CACHE_MAX_AGE && Array.isArray(cached.points)) {
      return { points: cached.points, source: "local OSM cache" };
    }
  } catch {}
  const query = `[out:json][timeout:50];(node["natural"="tree"](${box.south},${box.west},${box.north},${box.east});way["natural"="tree_row"](${box.south},${box.west},${box.north},${box.east});way["natural"="wood"](${box.south},${box.west},${box.north},${box.east});way["landuse"="forest"](${box.south},${box.west},${box.north},${box.east});relation["natural"="wood"](${box.south},${box.west},${box.north},${box.east});relation["landuse"="forest"](${box.south},${box.west},${box.north},${box.east}););out body geom;`;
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

  const treePoints = [], polygons = [];
  for (const element of data.elements || []) {
    const tags = element.tags || {};
    if (element.type === "node" && tags.natural === "tree") {
      const p = toLocal(element.lat, element.lon);
      treePoints.push({ x: p.x, z: p.z, h: parseHeight(tags) || (10 + hash(element.id, element.lat, 4) * 13) });
    } else if (element.type === "way" && Array.isArray(element.geometry)) {
      const line = element.geometry;
      if (tags.natural === "tree_row") {
        for (let i = 0; i < line.length - 1; i++) {
          const a = line[i], b = line[i + 1];
          const distance = Math.hypot((b.lon - a.lon) * 111320 * Math.cos(ORIGIN.lat * Math.PI / 180), (b.lat - a.lat) * 110540);
          const steps = Math.max(1, Math.ceil(distance / 8));
          for (let j = 0; j <= steps; j++) {
            const t = j / steps, lat = a.lat + (b.lat - a.lat) * t, lon = a.lon + (b.lon - a.lon) * t;
            const p = toLocal(lat, lon);
            treePoints.push({ x: p.x, z: p.z, h: 11 + hash(element.id, j, 5) * 12 });
          }
        }
      } else if ((tags.natural === "wood" || tags.landuse === "forest") && line.length >= 4) {
        const first = line[0], last = line[line.length - 1];
        if (Math.abs(first.lat-last.lat)<1e-7 && Math.abs(first.lon-last.lon)<1e-7) {
          polygons.push({ outer: line, inners: [] });
        }
      }
    } else if (element.type === "relation" &&
      (tags.natural === "wood" || tags.landuse === "forest") &&
      Array.isArray(element.members)) {
      const rings = stitchRings(element.members.filter(member => member.type === "way"));
      for (const outer of rings.outer) polygons.push({ outer, inners: rings.inner });
    }
  }

  // Fill mapped natural=wood zones at forest density. Process polygons nearest
  // the resort first so the safety cap never starves the playable area.
  // Keep every generated point; do not globally stride/thin the woodland grid.
  polygons.sort((a, b) => {
    const center = polygon => {
      const ring = polygon.outer;
      let lat = 0, lon = 0;
      for (const p of ring) { lat += p.lat; lon += p.lon; }
      return toLocal(lat / ring.length, lon / ring.length);
    };
    const pa = center(a), pb = center(b);
    return Math.hypot(pa.x, pa.z) - Math.hypot(pb.x, pb.z);
  });
  const points = [];
  const spacing = 2.8;
  const latStep = spacing / 110540;
  const lonStep = spacing / (111320 * Math.cos(ORIGIN.lat * Math.PI / 180));
  for (let pi = 0; pi < polygons.length; pi++) {
    const polygon = polygons[pi], ring = polygon.outer;
    const lats = ring.map(p => p.lat), lons = ring.map(p => p.lon);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLon = Math.min(...lons), maxLon = Math.max(...lons);
    const r0 = Math.floor(minLat / latStep), r1 = Math.ceil(maxLat / latStep);
    const c0 = Math.floor(minLon / lonStep), c1 = Math.ceil(maxLon / lonStep);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const lat = (r + 0.5 + hash(r, c, pi) * 0.25) * latStep;
        const lon = (c + 0.5 + hash(c, r, pi + 1) * 0.25) * lonStep;
        if (!insideWoodland(lat, lon, polygon)) continue;
        const p = toLocal(lat, lon);
        points.push({ x: p.x, z: p.z, h: 12 + hash(r, c, pi + 2) * 14 });
        if (points.length >= MAX_TREES) break;
      }
      if (points.length >= MAX_TREES) break;
    }
    if (points.length >= MAX_TREES) break;
  }
  for (const p of treePoints) {
    if (points.length >= MAX_TREES) break;
    points.push(p);
  }
  // Deduplicate overlaps between mapped tree nodes/rows and filled woodland.
  const seen = new Set(), unique = [];
  for (const p of points) {
    const key = Math.round(p.x / 3) + "_" + Math.round(p.z / 3);
    if (seen.has(key)) continue;
    seen.add(key); unique.push(p);
    if (unique.length >= MAX_TREES) break;
  }
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ key, saved: Date.now(), points: unique })); } catch {}
  return { points: unique, source: "OpenStreetMap live query" };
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
  }

  async load() {
    if (this._loadPromise) return this._loadPromise;
    this._loadPromise = (async () => {
      this.message = "Loading four GLB tree LODs…";
      await this._loadModels();
      this.message = "Querying OpenStreetMap tree and woodland data…";
      const result = await fetchOsm();
      this.points = result.points;
      this.sourceName = result.source;
      this.ready = true;
      this._rebuild();
      this.message = `${this.points.length.toLocaleString()} mapped/generated woodland trees · ${this.sourceName} · © OpenStreetMap contributors`;
      return { message: this.message, engine: "Babylon.js" };
    })();
    return this._loadPromise;
  }

  _rebuild() {
    if (!this.ready || !this.terrain.tiles.size) return;
    const groups = this.lods.map(models => models.map(() => []));
    const cam = this.camera.position;
    let count = 0;
    for (let i = 0; i < this.points.length; i++) {
      const p = this.points[i];
      if (Math.hypot(p.x - cam.x, p.z - cam.z) > 2450) continue;
      const y = this.terrain.getHeight(p.x, p.z);
      if (y === undefined) continue;
      const distance = Math.hypot(p.x - cam.x, p.z - cam.z);
      const requestedLod = distance < LOD_LIMITS[0] ? 0 : distance < LOD_LIMITS[1] ? 1 : distance < LOD_LIMITS[2] ? 2 : 3;
      // Some GLBs may contain no renderable meshes at a particular detail level.
      // Fall back to the nearest available LOD instead of indexing an empty array.
      let lod = requestedLod;
      if (!this.lods[lod]?.length) {
        const available = this.lods
          .map((models, index) => models?.length ? index : -1)
          .filter(index => index >= 0);
        if (!available.length) continue;
        lod = available.reduce((best, index) =>
          Math.abs(index - requestedLod) < Math.abs(best - requestedLod) ? index : best
        , available[0]);
      }
      const models = this.lods[lod];
      const modelCount = models.length;
      const variant = Math.min(modelCount - 1, Math.floor(hash(p.x, p.z, 23) * modelCount));
      const source = models[variant];
      if (!source || typeof source.getBoundingInfo !== "function") continue;
      const bounds = source.getBoundingInfo().boundingBox;
      const modelHeight = Math.max(0.001, bounds.maximum.y - bounds.minimum.y);
      const desiredHeight = p.h * (0.88 + hash(p.x, p.z, 17) * 0.24);
      const scale = desiredHeight / modelHeight;
      const angle = hash(p.x, p.z, 31) * Math.PI * 2;
      const matrix = Matrix.Compose(
        new Vector3(scale, scale, scale),
        Quaternion.RotationAxis(Axis.Y, angle),
        new Vector3(p.x, y - bounds.minimum.y * scale, p.z)
      );
      groups[lod][variant].push(...matrix.m);
      count++;
    }
    for (let lod = 0; lod < this.lods.length; lod++) {
      for (let variant = 0; variant < this.lods[lod].length; variant++) {
        const mesh = this.lods[lod][variant];
        const values = groups[lod][variant];
        if (values.length) mesh.thinInstanceSetBuffer("matrix", new Float32Array(values), 16, true);
        else mesh.thinInstanceCount = 0;
        mesh.setEnabled(true);
      }
    }
    this.rendered = count;
    this.lastBuild = performance.now();
    this.lastCamera.copyFrom(cam);
  }

  update(now, lastCameraMove) {
    if (!this.ready || !this.terrain.tiles.size) return;
    const moved = Vector3.DistanceSquared(this.camera.position, this.lastCamera) > 360000;
    if (now - lastCameraMove > 1100 && (this.lastBuild === 0 || moved) && now - this.lastBuild > 900) {
      this._rebuild();
    }
  }

  stats() {
    return this.ready
      ? `OSM trees ${this.rendered.toLocaleString()} · 4 GLB LODs · ${this.sourceName}`
      : this.message;
  }
}
