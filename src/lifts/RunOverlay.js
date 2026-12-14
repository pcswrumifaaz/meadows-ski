// Ski runs as colored ribbons draped on the terrain (green / blue / black by OSM difficulty). Areas are drawn as thin outlines.
import * as THREE from 'three';

const COLORS = { novice: 0x2fa84f, easy: 0x2fa84f, intermediate: 0x2a6fdb, advanced: 0x15181c, expert: 0x15181c, freeride: 0xe08a1e, '': 0xe08a1e };
const WIDTH = 7, OUTLINE = 1.6, SAMPLE = 6, LIFT = 0.5, BUILDS_PER_UPDATE = 3;
const mats = new Map(); const matFor = c => { if (!mats.has(c)) mats.set(c, new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); return mats.get(c); };

export function resample(line, step) { // evenly spaced points along a polyline
  const out = [line[0]]; let carry = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]); let s = step - carry;
    while (s <= len) { const u = s / len; out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]); s += step; }
    carry = len - (s - step);
  }
  const last = line[line.length - 1], p = out[out.length - 1]; if (Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.5) out.push(last);
  return out;
}

export class RunOverlay {
  constructor(scene, terrain) { this.terrain = terrain; this.group = new THREE.Group(); scene.add(this.group); this.items = []; }

  setData(data) {
    for (const it of this.items) if (it.mesh) this._free(it);
    const mk = (r, outline) => ({ run: r, outline, pts: resample(r.line, SAMPLE), mesh: null, lvl: 99 });
    this.items = [...(data.runs || []).filter(r => r.line.length >= 2).map(r => mk(r, false)), ...(data.areas || []).filter(r => r.line.length >= 3).map(r => mk(r, true))];
  }
  _free(it) { this.group.remove(it.mesh); it.mesh.geometry.dispose(); it.mesh = null; }

  update() {
    let budget = BUILDS_PER_UPDATE;
    for (const it of this.items) {
      if (budget <= 0) break;
      const pts = it.pts; let lvl = 0, ok = true;
      for (const p of pts) { const l = this.terrain.levelAt(p[0], p[1]); if (l === undefined) { ok = false; break; } lvl = Math.max(lvl, l); }
      if (!ok || (it.mesh && lvl >= it.lvl)) continue;
      const mesh = this._ribbon(pts, it.outline ? OUTLINE : WIDTH, COLORS[it.run.difficulty] ?? COLORS['']); if (!mesh) continue;
      if (it.mesh) this._free(it); it.mesh = mesh; it.lvl = lvl; this.group.add(mesh); budget--;
    }
  }

  _ribbon(pts, width, color) {
    const n = pts.length, pos = new Float32Array(n * 6), idx = []; if (n < 2) return null;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1, nx = -dz / len * width / 2, nz = dx / len * width / 2;
      const lx = pts[i][0] + nx, lz = pts[i][1] + nz, rx = pts[i][0] - nx, rz = pts[i][1] - nz; // each edge follows the ground under it, so cross-slopes do not sink one side
      pos.set([lx, (this.terrain.getHeight(lx, lz) ?? 0) + LIFT, lz, rx, (this.terrain.getHeight(rx, rz) ?? 0) + LIFT, rz], i * 6);
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx);
    const mesh = new THREE.Mesh(g, matFor(color)); mesh.frustumCulled = true; mesh.renderOrder = 2; return mesh;
  }
  stats() { return `runs ${this.items.filter(i => i.mesh).length}/${this.items.length}`; }
}
