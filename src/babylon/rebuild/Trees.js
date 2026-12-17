import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";

const CHUNK = 160;
const GRID = 28;
const RANGE = 1500;

function hash(x, z, salt = 0) {
  let n = (Math.imul(Math.floor(x * 1000), 73856093) ^
    Math.imul(Math.floor(z * 1000), 19349663) ^
    Math.imul(salt + 1, 83492791)) >>> 0;
  n ^= n >>> 16; n = Math.imul(n, 0x7feb352d); n ^= n >>> 15;
  n = Math.imul(n, 0x846ca68b); n ^= n >>> 16;
  return n / 4294967296;
}

function makeBlock(name, color, scene) {
  const material = new StandardMaterial(name + "-material", scene);
  material.diffuseColor = color;
  material.specularColor = new Color3(0.04, 0.04, 0.04);
  const mesh = MeshBuilder.CreateBox(name, { size: 1 }, scene);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.setEnabled(false);
  return mesh;
}

export class WorldTrees {
  constructor(scene, terrain, camera) {
    this.scene = scene;
    this.terrain = terrain;
    this.camera = camera;
    this.pending = [];
    this.queued = new Set();
    this.batches = new Map();
    this.placed = 0;
    this.status = "Preparing block forest";
    this.lastBuild = 0;
    this.lastScan = 0;
    this.ready = false;
    this.trunkSource = makeBlock("block-tree-trunk-source", new Color3(0.29, 0.16, 0.08), scene);
    this.crownSource = makeBlock("block-tree-crown-source", new Color3(0.12, 0.31, 0.12), scene);
  }

  async load() {
    this.ready = true;
    this.status = "Procedural block forest · no external woodland data";
    return this.status;
  }

  scanChunks(now) {
    if (now - this.lastScan < 700) return;
    this.lastScan = now;
    const cx = Math.floor(this.camera.position.x / CHUNK);
    const cz = Math.floor(this.camera.position.z / CHUNK);
    const radius = Math.ceil(RANGE / CHUNK);
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = cx + dx, z = cz + dz;
        const key = x + ":" + z;
        const wx = (x + 0.5) * CHUNK - this.camera.position.x;
        const wz = (z + 0.5) * CHUNK - this.camera.position.z;
        if (wx * wx + wz * wz > RANGE * RANGE) continue;
        if (!this.queued.has(key) && !this.batches.has(key)) {
          this.queued.add(key);
          this.pending.push({ x, z, key });
        }
      }
    }
    this.pending.sort((a, b) => {
      const ax = (a.x + 0.5) * CHUNK - this.camera.position.x;
      const az = (a.z + 0.5) * CHUNK - this.camera.position.z;
      const bx = (b.x + 0.5) * CHUNK - this.camera.position.x;
      const bz = (b.z + 0.5) * CHUNK - this.camera.position.z;
      return ax * ax + az * az - (bx * bx + bz * bz);
    });
  }

  buildChunk(chunk) {
    const trunkMatrices = [];
    const crownMatrices = [];
    const missing = [];
    const startX = chunk.x * CHUNK;
    const startZ = chunk.z * CHUNK;
    for (let gz = 0; gz < CHUNK / GRID; gz++) {
      for (let gx = 0; gx < CHUNK / GRID; gx++) {
        const seedX = startX + gx * GRID;
        const seedZ = startZ + gz * GRID;
        if (hash(seedX, seedZ, 1) > 0.72) continue;
        const x = seedX + 5 + hash(seedX, seedZ, 2) * (GRID - 10);
        const z = seedZ + 5 + hash(seedX, seedZ, 3) * (GRID - 10);
        const ground = this.terrain.getHeight(x, z);
        if (ground === undefined) {
          missing.push(chunk);
          continue;
        }
        const height = 5 + hash(x, z, 4) * 6;
        const width = 2.5 + hash(x, z, 5) * 2;
        const trunkHeight = height * 0.38;
        const trunkWidth = width * 0.34;
        const trunk = Matrix.Compose(
          new Vector3(trunkWidth, trunkHeight, trunkWidth),
          Matrix.Identity().toQuaternion(),
          new Vector3(x, ground + trunkHeight / 2, z)
        );
        const crown = Matrix.Compose(
          new Vector3(width, height * 0.68, width),
          Matrix.Identity().toQuaternion(),
          new Vector3(x, ground + trunkHeight + height * 0.34, z)
        );
        trunkMatrices.push(...trunk.m);
        crownMatrices.push(...crown.m);
      }
    }
    if (missing.length) {
      this.queued.delete(chunk.key);
      this.pending.push(chunk);
      return;
    }
    if (!trunkMatrices.length) {
      this.batches.set(chunk.key, []);
      return;
    }
    const trunk = this.trunkSource.clone("block-trunks-" + chunk.key, null, true);
    const crowns = this.crownSource.clone("block-crowns-" + chunk.key, null, true);
    trunk.setEnabled(true);
    crowns.setEnabled(true);
    trunk.thinInstanceSetBuffer("matrix", new Float32Array(trunkMatrices), 16, true);
    crowns.thinInstanceSetBuffer("matrix", new Float32Array(crownMatrices), 16, true);
    trunk.thinInstanceRefreshBoundingInfo(true);
    crowns.thinInstanceRefreshBoundingInfo(true);
    trunk.computeWorldMatrix(true);
    crowns.computeWorldMatrix(true);
    this.batches.set(chunk.key, [trunk, crowns]);
    this.placed += trunkMatrices.length / 16;
  }

  update(now) {
    if (!this.ready) return;
    this.scanChunks(now);
    if (now - this.lastBuild < 80 || !this.pending.length) return;
    const chunk = this.pending.shift();
    this.buildChunk(chunk);
    this.lastBuild = now;
    this.status = this.placed.toLocaleString() + " block trees placed";
  }

  stats() {
    return this.ready
      ? this.placed.toLocaleString() + " block trees · " + this.pending.length + " chunks queued"
      : this.status;
  }
}
