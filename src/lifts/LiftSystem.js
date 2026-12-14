// Lifts: terminal buildings, towers with crossarms, sagging cables (up and down strand), and moving chairs/cabins.
// Everything is built from the baked OSM data and sits on the terrain; rebuilt when finer terrain loads under it.
import * as THREE from 'three';

const CLEAR_TOWER = 9, CLEAR_END = 4, MIN_CLEAR = 3.5, HG = 1.9, SAG_H = 600, STEP = 4, MAX_TOWER = 38, EST_SPACING = 55, BUILDS_PER_UPDATE = 2;
const CHAIR_TYPES = new Set(['chair_lift', 'gondola', 'cable_car', 'mixed_lift']);
const M = { steel: new THREE.MeshStandardMaterial({ color: 0x8d969d, roughness: 0.6, metalness: 0.4 }), house: new THREE.MeshStandardMaterial({ color: 0x5b5148, roughness: 0.85 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x3b3f44, roughness: 0.8 }), chair: new THREE.MeshStandardMaterial({ color: 0xc23b2a, roughness: 0.7 }),
  cabin: new THREE.MeshStandardMaterial({ color: 0xb8c4cc, roughness: 0.4, metalness: 0.2 }), cable: new THREE.LineBasicMaterial({ color: 0x20262b }) };
const box = (w, h, d, x = 0, y = 0, z = 0) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
const merge = parts => { // tiny merge for plain indexed geometries (position + normal only)
  let nv = 0, ni = 0; for (const g of parts) { nv += g.attributes.position.count; ni += g.index.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), idx = new Uint32Array(ni); let vo = 0, io = 0;
  for (const g of parts) { pos.set(g.attributes.position.array, vo * 3); nor.set(g.attributes.normal.array, vo * 3); for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.array[i] + vo; vo += g.attributes.position.count; io += g.index.count; g.dispose(); }
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setIndex(new THREE.BufferAttribute(idx, 1)); return out;
};
const pole = (() => { const g = new THREE.CylinderGeometry(0.17, 0.27, 1, 8); g.translate(0, 0.5, 0); return g; })();               // unit height, base at y = 0
const head = (() => { const sh = (x) => { const g = new THREE.CylinderGeometry(0.32, 0.32, 0.35, 8); g.translate(x, 0.45, 0); return g; };
  return merge([box(5.4, 0.45, 0.7, 0, 0, 0), sh(-HG), sh(HG), box(0.5, 0.9, 0.6, 0, -0.1, 0)]); })();                          // crossarm along local X + two sheave assemblies
const chairGeo = merge([(() => { const g = new THREE.CylinderGeometry(0.04, 0.04, 1.6, 5); g.translate(0, -0.8, 0); return g; })(), box(1.9, 0.14, 0.62, 0, -1.65, 0.1), box(1.9, 0.6, 0.1, 0, -1.4, -0.2)]);
const cabinGeo = merge([(() => { const g = new THREE.CylinderGeometry(0.05, 0.05, 1.1, 5); g.translate(0, -0.55, 0); return g; })(), box(2.4, 1.9, 2.0, 0, -2.1, 0)]);

function segPoint(cum, pts, s) { // position along a polyline of {x,y,z} by distance s (cum = cumulative lengths)
  let lo = 0, hi = cum.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi], len = cum[hi] - cum[lo] || 1, u = (s - cum[lo]) / len;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u, dx: b.x - a.x, dz: b.z - a.z };
}

export class LiftSystem {
  constructor(scene, terrain) { this.terrain = terrain; this.group = new THREE.Group(); scene.add(this.group); this.items = []; this.dummy = new THREE.Object3D(); this.animAccum = 0; }

  setData(data) {
    for (const it of this.items) { if (it.obj) this._free(it); }
    this.items = (data.lifts || []).filter(l => l.line.length >= 2 && l.length >= 40).map(lift => ({ lift, obj: null, lvl: 99, failed: 0 }));
  }

  _free(it) { this.group.remove(it.obj); it.obj.traverse(o => { o.geometry?.dispose?.(); if (o.dispose && o.isInstancedMesh) o.dispose(); }); it.obj = null; it.anim = null; }

  update() {
    let budget = BUILDS_PER_UPDATE;
    for (const it of this.items) {
      if (budget <= 0) break;
      const l = it.lift, ends = [l.line[0], l.line[l.line.length - 1]], lvl = Math.max(...ends.map(p => this.terrain.levelAt(p[0], p[1]) ?? 99));
      if (lvl === 99 || (it.obj && lvl >= it.lvl)) continue;
      const built = this._build(it); if (built) { if (it.obj) this._free(it); it.obj = built.group; it.anim = built.anim; it.debug = built.debug; it.lvl = lvl; this.group.add(it.obj); budget--; }
    }
  }

  _build(it) {
    const T = this.terrain, lift = it.lift; let line = lift.line.map(p => [p[0], p[1]]), pylons = lift.pylons.map(p => ({ ...p })), L0 = lift.length;
    const gs = line.map(p => T.getHeight(p[0], p[1])); if (gs[0] === undefined || gs[gs.length - 1] === undefined) return null;
    const flipped = gs[0] > gs[gs.length - 1] + 10;
    if (flipped) { line = line.reverse(); pylons = pylons.map(p => ({ ...p, s: L0 - p.s })).reverse(); } // OSM draws lifts uphill; fix if a way was drawn the other way
    // nodes along the lift: bottom terminal, towers, top terminal
    const at = s => { let acc = 0; for (let i = 0; i < line.length - 1; i++) { const a = line[i], b = line[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (acc + len >= s || i === line.length - 2) { const u = Math.min(1, Math.max(0, (s - acc) / (len || 1))); return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; } acc += len; } return line[line.length - 1]; };
    let towers = pylons.filter(p => p.s > 6 && p.s < L0 - 6);
    if (towers.length < 2) { towers = []; for (let s = EST_SPACING; s < L0 - 25; s += EST_SPACING) { const p = at(s); towers.push({ x: p[0], z: p[1], s, est: true }); } }
    const nodes = [{ x: line[0][0], z: line[0][1], end: true }, ...towers.map(t => ({ x: t.x, z: t.z })), { x: line[line.length - 1][0], z: line[line.length - 1][1], end: true }];
    for (const n of nodes) { n.g = T.getHeight(n.x, n.z); if (n.g === undefined) return null; n.a = n.g + (n.end ? CLEAR_END : CLEAR_TOWER); }
    const spans = []; for (let i = 0; i < nodes.length - 1; i++) { const a = nodes[i], b = nodes[i + 1], len = Math.hypot(b.x - a.x, b.z - a.z); spans.push({ a, b, len, sag: len * len / (8 * SAG_H), dx: (b.x - a.x) / len, dz: (b.z - a.z) / len }); }
    const cableY = (sp, u) => sp.a.a + (sp.b.a - sp.a.a) * u - sp.sag * 4 * u * (1 - u);
    for (let iter = 0; iter < 25; iter++) { // raise towers until the cable clears the ground everywhere
      let worst = 0;
      for (const sp of spans) {
        const n = Math.max(2, Math.ceil(sp.len / 5)); let def = 0;
        for (let k = 0; k <= n; k++) { const u = k / n, g = T.getHeight(sp.a.x + (sp.b.x - sp.a.x) * u, sp.a.z + (sp.b.z - sp.a.z) * u); if (g === undefined) return null; def = Math.max(def, g + MIN_CLEAR - cableY(sp, u)); }
        if (def > 0.01) {
          worst = Math.max(worst, def);
          const fa = !sp.a.end, fb = !sp.b.end; // only towers move; terminals only rise when a span has no towers at all
          if (fa && fb) { sp.a.a += def * 0.6; sp.b.a += def * 0.6; } else if (fa) sp.a.a += def + 0.05; else if (fb) sp.b.a += def + 0.05; else { sp.a.a += def * 0.5 + 0.05; sp.b.a += def * 0.5 + 0.05; }
        }
      }
      if (worst < 0.01) break;
    }
    for (const n of nodes) if (!n.end) n.a = Math.min(n.a, n.g + MAX_TOWER);
    // sample the centre cable, then the two strands
    const C = []; spans.forEach((sp, i) => { const n = Math.max(2, Math.ceil(sp.len / STEP)); for (let k = i ? 1 : 0; k <= n; k++) { const u = k / n; C.push({ x: sp.a.x + (sp.b.x - sp.a.x) * u, y: cableY(sp, u), z: sp.a.z + (sp.b.z - sp.a.z) * u, dx: sp.dx, dz: sp.dz }); } });
    const off = (p, sgn) => ({ x: p.x - p.dz * HG * sgn, y: p.y, z: p.z + p.dx * HG * sgn });
    const up = C.map(p => off(p, 1)), dn = C.map(p => off(p, -1)), group = new THREE.Group(), seg = [];
    for (const strand of [up, dn]) for (let i = 0; i < strand.length - 1; i++) seg.push(strand[i].x, strand[i].y, strand[i].z, strand[i + 1].x, strand[i + 1].y, strand[i + 1].z);
    const cable = new THREE.BufferGeometry(); cable.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3)); group.add(new THREE.LineSegments(cable, M.cable));
    // towers
    const tw = nodes.slice(1, -1), d = this.dummy; let minClear = 1e9;
    if (tw.length) {
      const poles = new THREE.InstancedMesh(pole, M.steel, tw.length), heads = new THREE.InstancedMesh(head, M.steel, tw.length);
      tw.forEach((n, i) => { const nx = -((spans[i].dz + (spans[i + 1]?.dz ?? spans[i].dz)) / 2), nz = (spans[i].dx + (spans[i + 1]?.dx ?? spans[i].dx)) / 2;
        d.position.set(n.x, n.g - 0.6, n.z); d.rotation.set(0, Math.atan2(-nz, nx), 0); d.scale.set(1, Math.max(2, n.a - n.g + 0.6), 1); d.updateMatrix(); poles.setMatrixAt(i, d.matrix);
        d.position.set(n.x, n.a - 0.35, n.z); d.scale.set(1, 1, 1); d.updateMatrix(); heads.setMatrixAt(i, d.matrix); });
      group.add(poles, heads);
    }
    for (const sp of spans) for (let k = 0; k <= 12; k++) { const u = k / 12, g = T.getHeight(sp.a.x + (sp.b.x - sp.a.x) * u, sp.a.z + (sp.b.z - sp.a.z) * u); minClear = Math.min(minClear, cableY(sp, u) - g); }
    // terminals: building behind the bottom end, beyond the top end, with a bullwheel
    [[nodes[0], spans[0], -1], [nodes[nodes.length - 1], spans[spans.length - 1], 1]].forEach(([n, sp, dir]) => {
      const cx = n.x + sp.dx * dir * 3.6, cz = n.z + sp.dz * dir * 3.6, g = Math.min(T.getHeight(cx, cz) ?? n.g, n.g) - 1.2, yaw = Math.atan2(sp.dx, sp.dz);
      const hse = new THREE.Mesh(box(5.2, 5.6, 8.4), M.house), roof = new THREE.Mesh(box(5.8, 0.5, 9.0, 0, 3.05, 0), M.roof), wheel = new THREE.Mesh(new THREE.CylinderGeometry(HG + 0.2, HG + 0.2, 0.35, 16), M.steel);
      hse.position.set(cx, g + 2.8, cz); roof.position.set(cx, g + 5.6, cz); hse.rotation.y = roof.rotation.y = yaw; wheel.position.set(n.x, n.a - 0.2, n.z); group.add(hse, roof, wheel);
    });
    // chairs / cabins on a closed loop: up strand, turn at the top, down strand, turn at the bottom
    let anim = null, chairs = 0;
    if (CHAIR_TYPES.has(lift.type)) {
      const loop = [...up], arc = (c, sgn, dir) => { for (let k = 1; k < 9; k++) { const f = Math.PI * k / 9, o = { x: c.x - c.dz * HG * Math.cos(f) * sgn + c.dx * dir * HG * Math.sin(f), y: c.y, z: c.z + c.dx * HG * Math.cos(f) * sgn + c.dz * dir * HG * Math.sin(f) }; loop.push(o); } };
      arc(C[C.length - 1], 1, 1); for (let i = dn.length - 1; i >= 0; i--) loop.push(dn[i]); arc(C[0], -1, -1); loop.push(up[0]);
      const cum = [0]; for (let i = 1; i < loop.length; i++) cum.push(cum[i - 1] + Math.hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y, loop[i].z - loop[i - 1].z));
      const cabin = lift.type === 'gondola' || lift.type === 'cable_car' || lift.bubble, spacing = cabin ? 48 : lift.detachable ? 16 : 14, n = Math.max(2, Math.floor(cum[cum.length - 1] / spacing)), total = cum[cum.length - 1];
      const mesh = new THREE.InstancedMesh(cabin ? cabinGeo : chairGeo, cabin ? M.cabin : M.chair, n); mesh.frustumCulled = false; group.add(mesh); chairs = n;
      let phase = 0; const place = () => { for (let i = 0; i < n; i++) { const p = segPoint(cum, loop, (phase + i * total / n) % total); d.position.set(p.x, p.y, p.z); d.rotation.set(0, Math.atan2(p.dx, p.dz), 0); d.scale.set(1, 1, 1); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix); } mesh.instanceMatrix.needsUpdate = true; };
      place(); anim = dt => { phase = (phase + lift.speed * dt) % total; place(); }; anim.get = () => phase;
    }
    return { group, anim, debug: { flipped, towers: tw.length, chairs, minClear, spans: spans.length, length: spans.reduce((s, sp) => s + sp.len, 0) } };
  }

  animate(dt) { this.animAccum += dt; if (this.animAccum < 1 / 30) return; const step = this.animAccum; this.animAccum = 0; for (const it of this.items) it.anim?.(step); }
  stats() { const b = this.items.filter(i => i.obj); return `lifts ${b.length}/${this.items.length}, towers ${b.reduce((s, i) => s + (i.debug?.towers || 0), 0)}`; }
}
