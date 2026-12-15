// Detailed lift infrastructure: lattice towers, sheave trains, realistic station buildings,
// twin tubular haul ropes, and articulated chair/gondola cabins. Lift paths remain terrain-driven.
import * as THREE from 'three';

const HG = 1.9, SAG_H = 600, STEP = 4, MAX_TOWER = 38, EST_SPACING = 55, BUILDS_PER_UPDATE = 2;
const CHAIR_TYPES = new Set(['chair_lift', 'gondola', 'cable_car', 'mixed_lift']);
const M = {
  steel: new THREE.MeshStandardMaterial({ color: 0x87939c, roughness: 0.48, metalness: 0.72 }),
  steelDark: new THREE.MeshStandardMaterial({ color: 0x303a42, roughness: 0.62, metalness: 0.62 }),
  structure: new THREE.MeshStandardMaterial({ color: 0x777d80, roughness: 0.82 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x303941, roughness: 0.78, metalness: 0.18 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x527687, roughness: 0.22, metalness: 0.25, transparent: true, opacity: 0.72, depthWrite: false }),
  bubble: new THREE.MeshStandardMaterial({ color: 0x9bc8d8, roughness: 0.16, metalness: 0.12, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }),
  accent: new THREE.MeshStandardMaterial({ color: 0xb9362e, roughness: 0.6 }),
  chair: new THREE.MeshStandardMaterial({ color: 0x252f37, roughness: 0.54, metalness: 0.5 }),
  cushion: new THREE.MeshStandardMaterial({ color: 0xb9362e, roughness: 0.78 }),
  cabin: new THREE.MeshStandardMaterial({ color: 0xcbd2d5, roughness: 0.48, metalness: 0.22 }),
  cable: new THREE.MeshStandardMaterial({ color: 0x262d33, roughness: 0.42, metalness: 0.82 }),
  sheave: new THREE.MeshStandardMaterial({ color: 0x20282e, roughness: 0.5, metalness: 0.72 })
};

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_CYLINDER = new THREE.CylinderGeometry(1, 1, 1, 8);
const SHARED_GEOMETRIES = new Set([UNIT_BOX, UNIT_CYLINDER]);

function merge(parts) {
  if (!parts.length) return new THREE.BufferGeometry();
  let nv = 0, ni = 0;
  for (const g of parts) { nv += g.attributes.position.count; ni += g.index.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, vo * 3);
    nor.set(g.attributes.normal.array, vo * 3);
    for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.array[i] + vo;
    vo += g.attributes.position.count; io += g.index.count; g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _scale = new THREE.Vector3();
function addBoxPart(parts, size, center, rotation = new THREE.Euler()) {
  const g = UNIT_BOX.clone();
  _q.setFromEuler(rotation);
  _scale.set(size[0], size[1], size[2]);
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(center[0], center[1], center[2]), _q, _scale));
  parts.push(g);
}
function addBeamPart(parts, a, b, thickness, depth = thickness) {
  const start = new THREE.Vector3(a[0], a[1], a[2]);
  const end = new THREE.Vector3(b[0], b[1], b[2]);
  const delta = end.clone().sub(start);
  const len = delta.length();
  if (len < 0.001) return;
  _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), delta.normalize());
  _scale.set(len, thickness, depth);
  const mid = start.add(end).multiplyScalar(0.5);
  const g = UNIT_BOX.clone();
  g.applyMatrix4(new THREE.Matrix4().compose(mid, _q, _scale));
  parts.push(g);
}
function addRodPart(parts, a, b, radius) {
  const start = new THREE.Vector3(a[0], a[1], a[2]), end = new THREE.Vector3(b[0], b[1], b[2]);
  const delta = end.sub(start), len = delta.length();
  if (len < 0.001) return;
  _q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  _scale.set(radius, len, radius);
  const g = UNIT_CYLINDER.clone();
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5), _q, _scale));
  parts.push(g);
}
function addCable(group, strand) {
  const points = strand.map(p => new THREE.Vector3(p.x, p.y, p.z));
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.35);
  const length = points.reduce((sum, p, i) => i ? sum + p.distanceTo(points[i - 1]) : 0, 0);
  const tube = new THREE.TubeGeometry(curve, Math.max(32, Math.ceil(length / 2)), 0.026, 6, false);
  const mesh = new THREE.Mesh(tube, M.cable);
  mesh.castShadow = true;
  group.add(mesh);
}

function buildChairTemplates(seats = 4) {
  const frame = [], pads = [];
  const width = Math.max(1.55, seats * 0.56 + 0.28), edge = width * 0.5 - 0.12;
  // Per-seat cushions and back pads follow the lift's stated chair capacity.
  addRodPart(frame, [0, 0.08, 0], [0, -1.36, 0], 0.052);
  addBoxPart(frame, [0.34, 0.12, 0.22], [0, -0.12, 0]);
  addBoxPart(frame, [width, 0.12, 0.13], [0, -1.36, 0.04]);
  addBoxPart(frame, [width - 0.1, 0.10, 0.14], [0, -1.90, 0.05]);
  addBoxPart(frame, [width, 0.09, 0.10], [0, -1.96, -0.31]);
  addBoxPart(frame, [width, 0.09, 0.10], [0, -1.96, 0.38]);
  for (const x of [-edge, edge]) {
    addRodPart(frame, [x, -1.36, 0.02], [x, -1.93, 0.04], 0.045);
    addRodPart(frame, [x, -1.35, -0.25], [x, -1.93, -0.25], 0.035);
    addRodPart(frame, [x, -1.34, -0.25], [x, -1.32, 0.28], 0.035);
  }
  for (let i = 0; i < seats; i++) { const x = (i - (seats - 1) / 2) * (width / seats); addBoxPart(pads, [width / seats - 0.06, 0.13, 0.52], [x, -1.78, 0.06]); addBoxPart(pads, [width / seats - 0.06, 0.48, 0.10], [x, -1.48, -0.26]); }
  const chairFrame = merge(frame), chairPads = merge(pads);

  const cabinBody = [], cabinGlass = [], cabinTrim = [];
  addBoxPart(cabinBody, [2.5, 1.82, 2.15], [0, -2.05, 0]);
  addBoxPart(cabinBody, [2.62, 0.17, 2.28], [0, -1.10, 0]);
  addBoxPart(cabinBody, [2.42, 0.16, 2.08], [0, -2.99, 0]);
  addBoxPart(cabinTrim, [2.66, 0.10, 0.12], [0, -1.23, -1.12]);
  addBoxPart(cabinTrim, [2.66, 0.10, 0.12], [0, -1.23, 1.12]);
  addBoxPart(cabinTrim, [0.12, 0.10, 2.18], [-1.27, -1.23, 0]);
  addBoxPart(cabinTrim, [0.12, 0.10, 2.18], [1.27, -1.23, 0]);
  addBoxPart(cabinGlass, [2.22, 1.36, 0.045], [0, -2.03, -1.09]);
  addBoxPart(cabinGlass, [2.22, 1.36, 0.045], [0, -2.03, 1.09]);
  addBoxPart(cabinGlass, [0.045, 1.36, 1.95], [-1.26, -2.03, 0]);
  addBoxPart(cabinGlass, [0.045, 1.36, 1.95], [1.26, -2.03, 0]);
  addRodPart(cabinTrim, [0, -0.58, 0], [0, -1.12, 0], 0.06);
  const bubble = new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  return { chairFrame, chairPads, cabinBody: merge(cabinBody), cabinGlass: merge(cabinGlass), cabinTrim: merge(cabinTrim), bubble };
}
const TEMPLATE_CACHE = new Map();
function templatesForSeats(n) { if (!TEMPLATE_CACHE.has(n)) { const t = buildChairTemplates(n); for (const g of Object.values(t)) SHARED_GEOMETRIES.add(g); TEMPLATE_CACHE.set(n,t); } return TEMPLATE_CACHE.get(n); }
const TEMPLATES = templatesForSeats(4);

function segPointRaw(cum, pts, s) {
  const total = cum[cum.length - 1];
  s = ((s % total) + total) % total;
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi], len = cum[hi] - cum[lo] || 1, u = (s - cum[lo]) / len;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u };
}

// Smooth the heading over a short distance so cabins do not snap at each cable sample.
function segPoint(cum, pts, s) {
  const total = cum[cum.length - 1];
  const p = segPointRaw(cum, pts, s);
  const before = segPointRaw(cum, pts, s - 1.6);
  const after = segPointRaw(cum, pts, s + 1.6);
  let dx = after.x - before.x, dz = after.z - before.z;
  const len = Math.hypot(dx, dz) || 1;
  return { ...p, dx: dx / len, dz: dz / len };
}

export class LiftSystem {
  constructor(scene, terrain) {
    this.terrain = terrain;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.items = [];
    this.dummy = new THREE.Object3D();
    this.animAccum = 0;
    this.speedMode = 'normal'; this.speedMultiplier = 1;
  }

  setSpeedMode(mode) { const p = { slow:0.65, normal:1, fast:1.25, express:1.5 }; if (!(mode in p)) return false; this.speedMode=mode; this.speedMultiplier=p[mode]; return true; }

  setData(data) {
    for (const it of this.items) if (it.obj) this._free(it);
    this.items = (data.lifts || []).filter(l => l.line.length >= 2 && l.length >= 40)
      .map(lift => ({ lift, obj: null, lvl: 99, failed: 0 }));
  }

  _free(it) {
    this.group.remove(it.obj);
    it.obj.traverse(o => {
      if (o.geometry && !SHARED_GEOMETRIES.has(o.geometry)) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose?.();
    });
    it.obj = null;
    it.anim = null;
    it.ride = null;
  }

  update() {
    let budget = BUILDS_PER_UPDATE;
    for (const it of this.items) {
      if (budget <= 0) break;
      const l = it.lift, ends = [l.line[0], l.line[l.line.length - 1]];
      const lvl = Math.max(...ends.map(p => this.terrain.levelAt(p[0], p[1]) ?? 99));
      if (lvl === 99 || (it.obj && lvl >= it.lvl)) continue;
      const built = this._build(it);
      if (built) {
        if (it.obj) this._free(it);
        it.obj = built.group; it.anim = built.anim; it.ride = built.ride; it.debug = built.debug; it.lvl = lvl;
        this.group.add(it.obj); budget--;
      }
    }
  }

  _build(it) {
    const T = this.terrain, lift = it.lift;
    let line = lift.line.map(p => [p[0], p[1]]), pylons = lift.pylons.map(p => ({ ...p })), L0 = lift.length;
    const gs = line.map(p => T.getHeight(p[0], p[1]));
    if (gs[0] === undefined || gs[gs.length - 1] === undefined) return null;
    const flipped = gs[0] > gs[gs.length - 1];
    if (flipped) { line = line.reverse(); pylons = pylons.map(p => ({ ...p, s: L0 - p.s })).reverse(); }
    const at = s => {
      let acc = 0;
      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i], b = line[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (acc + len >= s || i === line.length - 2) {
          const u = Math.min(1, Math.max(0, (s - acc) / (len || 1)));
          return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
        }
        acc += len;
      }
      return line[line.length - 1];
    };
    let towers = pylons.filter(p => p.s > 6 && p.s < L0 - 6);
    if (towers.length < 2) {
      towers = [];
      for (let s = EST_SPACING; s < L0 - 25; s += EST_SPACING) {
        const p = at(s); towers.push({ x: p[0], z: p[1], s, est: true });
      }
    }

    const nodes = [
      { x: line[0][0], z: line[0][1], end: true },
      ...towers.map(t => ({ x: t.x, z: t.z })),
      { x: line[line.length - 1][0], z: line[line.length - 1][1], end: true }
    ];
    for (const n of nodes) {
      n.g = T.getHeight(n.x, n.z);
      if (n.g === undefined) return null;
      n.a = n.g + (n.end ? 4.1 : 9.5);
    }
    const spans = [];
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i], b = nodes[i + 1], len = Math.hypot(b.x - a.x, b.z - a.z);
      spans.push({ a, b, len, sag: len * len / (8 * SAG_H), dx: (b.x - a.x) / len, dz: (b.z - a.z) / len });
    }
    const cableY = (sp, u) => sp.a.a + (sp.b.a - sp.a.a) * u - sp.sag * 4 * u * (1 - u);
    for (let iter = 0; iter < 25; iter++) {
      let worst = 0;
      for (const sp of spans) {
        const n = Math.max(2, Math.ceil(sp.len / 5));
        let def = 0;
        for (let k = 0; k <= n; k++) {
          const u = k / n;
          const g = T.getHeight(sp.a.x + (sp.b.x - sp.a.x) * u, sp.a.z + (sp.b.z - sp.a.z) * u);
          if (g === undefined) return null;
          def = Math.max(def, g + 3.5 - cableY(sp, u));
        }
        if (def > 0.01) {
          worst = Math.max(worst, def);
          const fa = !sp.a.end, fb = !sp.b.end;
          if (fa && fb) { sp.a.a += def * 0.6; sp.b.a += def * 0.6; }
          else if (fa) sp.a.a += def + 0.05;
          else if (fb) sp.b.a += def + 0.05;
          else { sp.a.a += def * 0.5 + 0.05; sp.b.a += def * 0.5 + 0.05; }
        }
      }
      if (worst < 0.01) break;
    }
    for (const n of nodes) if (!n.end) n.a = Math.min(n.a, n.g + MAX_TOWER);

    const C = [];
    spans.forEach((sp, i) => {
      const n = Math.max(2, Math.ceil(sp.len / STEP));
      for (let k = i ? 1 : 0; k <= n; k++) {
        const u = k / n;
        C.push({ x: sp.a.x + (sp.b.x - sp.a.x) * u, y: cableY(sp, u), z: sp.a.z + (sp.b.z - sp.a.z) * u, dx: sp.dx, dz: sp.dz });
      }
    });
    const off = (p, sign) => ({ x: p.x - p.dz * HG * sign, y: p.y, z: p.z + p.dx * HG * sign });
    const up = C.map(p => off(p, 1)), dn = C.map(p => off(p, -1));
    const group = new THREE.Group();
    addCable(group, up);
    addCable(group, dn);

    // Lattice portal towers. Each lift gets one merged steel mesh plus instanced sheave wheels.
    const towerParts = [], wheelMatrices = [];
    const sideAxis = new THREE.Vector3();
    for (let i = 1; i < nodes.length - 1; i++) {
      const n = nodes[i], prev = spans[i - 1], next = spans[i];
      const fx = prev.dx + next.dx, fz = prev.dz + next.dz;
      const fl = Math.hypot(fx, fz) || 1;
      const forward = new THREE.Vector3(fx / fl, 0, fz / fl);
      sideAxis.set(-forward.z, 0, forward.x);
      const topY = n.a - 0.35, baseY = n.g + 0.25;
      const leftBase = [n.x - sideAxis.x * 2.15, baseY, n.z - sideAxis.z * 2.15];
      const rightBase = [n.x + sideAxis.x * 2.15, baseY, n.z + sideAxis.z * 2.15];
      const leftTop = [n.x - sideAxis.x * 2.95, topY, n.z - sideAxis.z * 2.95];
      const rightTop = [n.x + sideAxis.x * 2.95, topY, n.z + sideAxis.z * 2.95];
      const centerTop = [n.x, topY, n.z];
      addRodPart(towerParts, leftBase, leftTop, 0.14);
      addRodPart(towerParts, rightBase, rightTop, 0.14);
      addBeamPart(towerParts, leftTop, rightTop, 0.28, 0.32);
      addBeamPart(towerParts, leftBase, rightBase, 0.18, 0.18);
      addBeamPart(towerParts, [leftBase[0], baseY + (topY - baseY) * 0.48, leftBase[2]],
        [rightTop[0], baseY + (topY - baseY) * 0.48, rightTop[2]], 0.085);
      addBeamPart(towerParts, [rightBase[0], baseY + (topY - baseY) * 0.48, rightBase[2]],
        [leftTop[0], baseY + (topY - baseY) * 0.48, leftTop[2]], 0.085);
      // Fore-and-aft bracing makes the portal rigid instead of a pair of plain poles.
      const foreA = forward.clone().multiplyScalar(0.9);
      const pBL = [leftBase[0] - foreA.x, baseY, leftBase[2] - foreA.z];
      const pBR = [rightBase[0] - foreA.x, baseY, rightBase[2] - foreA.z];
      const pTL = [leftTop[0] - foreA.x, topY, leftTop[2] - foreA.z];
      const pTR = [rightTop[0] - foreA.x, topY, rightTop[2] - foreA.z];
      addRodPart(towerParts, pBL, pTR, 0.07);
      addRodPart(towerParts, pBR, pTL, 0.07);
      addRodPart(towerParts, leftBase, [leftBase[0] + foreA.x * 2, baseY, leftBase[2] + foreA.z * 2], 0.095);
      addRodPart(towerParts, rightBase, [rightBase[0] + foreA.x * 2, baseY, rightBase[2] + foreA.z * 2], 0.095);
      // Crossarm suspension brackets and cable sheave trains, four wheels per rope.
      for (const sign of [-1, 1]) {
        const cableCenter = [n.x + sideAxis.x * HG * sign, n.a - 0.12, n.z + sideAxis.z * HG * sign];
        addRodPart(towerParts, [cableCenter[0], topY, cableCenter[2]], cableCenter, 0.075);
        for (const along of [-0.72, -0.24, 0.24, 0.72]) {
          wheelMatrices.push({
            x: cableCenter[0] + forward.x * along,
            y: cableCenter[1] - 0.10,
            z: cableCenter[2] + forward.z * along,
            sx: sideAxis.x, sz: sideAxis.z
          });
        }
      }
      // Small ladder and rungs on the service side of the tower.
      const ladderX = n.x + sideAxis.x * 1.72, ladderZ = n.z + sideAxis.z * 1.72;
      addRodPart(towerParts, [ladderX, baseY + 0.7, ladderZ], [ladderX + foreA.x * 0.32, topY - 0.5, ladderZ + foreA.z * 0.32], 0.035);
      for (let r = 1; r < 8; r++) {
        const y = baseY + (topY - baseY) * r / 8;
        addBeamPart(towerParts, [ladderX - sideAxis.x * 0.12, y, ladderZ - sideAxis.z * 0.12],
          [ladderX + sideAxis.x * 0.12, y, ladderZ + sideAxis.z * 0.12], 0.035);
      }
    }
    if (towerParts.length) {
      const towerMesh = new THREE.Mesh(merge(towerParts), M.steel);
      towerMesh.castShadow = true; towerMesh.receiveShadow = true; group.add(towerMesh);
    }

    const sheaveGeo = merge([
      new THREE.TorusGeometry(0.27, 0.045, 7, 16),
      (() => { const g = new THREE.CylinderGeometry(0.19, 0.19, 0.22, 12); g.rotateX(Math.PI / 2); return g; })()
    ]);
    if (wheelMatrices.length) {
      const wheels = new THREE.InstancedMesh(sheaveGeo, M.sheave, wheelMatrices.length);
      wheels.castShadow = true;
      const axis = new THREE.Vector3(0, 0, 1), q = new THREE.Quaternion();
      wheelMatrices.forEach((p, i) => {
        q.setFromUnitVectors(axis, new THREE.Vector3(p.sx, 0, p.sz).normalize());
        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.quaternion.copy(q); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
        wheels.setMatrixAt(i, this.dummy.matrix);
      });
      wheels.instanceMatrix.needsUpdate = true; group.add(wheels);
    }

    // Enclosed terminals with glazed walls, roof trusses, platforms, drive equipment and bullwheels.
    const buildTerminal = (node, span, dir) => {
      const cx = node.x + span.dx * dir * 3.6, cz = node.z + span.dz * dir * 3.6;
      const ground = T.getHeight(cx, cz) ?? node.g;
      const yaw = Math.atan2(span.dx, span.dz);
      const station = new THREE.Group();
      station.position.set(cx, ground, cz); station.rotation.y = yaw; group.add(station);
      const buckets = { structure: [], glass: [], roof: [], steel: [], accent: [], dark: [] };
      const b = (kind, size, pos, rot = [0, 0, 0]) =>
        addBoxPart(buckets[kind], size, pos, new THREE.Euler(rot[0], rot[1], rot[2]));
      // Concrete plinth and enclosed lower wall sections.
      b('structure', [8.5, 0.48, 12.5], [0, 0.24, 0]);
      b('structure', [0.28, 1.55, 11.9], [-4.0, 1.18, 0]);
      b('structure', [0.28, 1.55, 11.9], [4.0, 1.18, 0]);
      b('structure', [7.8, 1.55, 0.28], [0, 1.18, -5.78]);
      b('structure', [7.8, 1.55, 0.28], [0, 1.18, 5.78]);
      // Tall glazing and its mullions on both sides and end walls.
      for (const x of [-3.86, 3.86]) {
        for (const z of [-4.35, -1.45, 1.45, 4.35]) b('glass', [0.055, 2.15, 2.5], [x, 2.95, z]);
        for (const z of [-5.75, -2.9, 0, 2.9, 5.75]) b('steel', [0.12, 4.25, 0.12], [x, 2.45, z]);
        b('steel', [0.13, 0.14, 11.9], [x, 4.45, 0]);
        b('steel', [0.11, 0.12, 11.9], [x, 1.95, 0]);
      }
      b('glass', [7.6, 2.15, 0.055], [0, 2.95, -5.62]);
      b('glass', [7.6, 2.15, 0.055], [0, 2.95, 5.62]);
      for (const z of [-5.72, 5.72]) {
        b('steel', [7.9, 0.14, 0.14], [0, 4.45, z]);
        for (const x of [-3.8, -1.9, 0, 1.9, 3.8]) b('steel', [0.12, 4.2, 0.12], [x, 2.45, z]);
      }
      // Pitched metal roof, ridge beam and transverse trusses.
      b('roof', [4.85, 0.26, 12.8], [-2.32, 4.78, 0], [0, 0, 0.20]);
      b('roof', [4.85, 0.26, 12.8], [2.32, 4.78, 0], [0, 0, -0.20]);
      b('steel', [0.24, 0.30, 12.9], [0, 5.28, 0]);
      for (const z of [-5.3, -3.2, -1.1, 1.1, 3.2, 5.3]) {
        b('steel', [7.9, 0.12, 0.12], [0, 4.35, z]);
        b('steel', [0.12, 1.1, 0.12], [-3.85, 4.85, z]);
        b('steel', [0.12, 1.1, 0.12], [3.85, 4.85, z]);
      }
      // Red station fascia, entry doors and passenger platform.
      b('accent', [5.0, 0.42, 0.16], [0, 4.02, -5.88]);
      b('accent', [1.45, 2.05, 0.08], [0, 1.68, -5.93]);
      b('steel', [8.7, 0.18, 2.7], [0, 0.75, -dir * 3.8]);
      b('steel', [8.3, 0.10, 0.10], [-4.0, 1.35, -dir * 3.8]);
      b('steel', [8.3, 0.10, 0.10], [4.0, 1.35, -dir * 3.8]);
      // Bullwheel: large sheave ring, hub, spokes and drive motor at the cable entry.
      const wheelZ = -dir * 3.6, wheelY = Math.max(2.8, node.a - ground - 0.15);
      const torus = new THREE.TorusGeometry(1.62, 0.095, 9, 32);
      const wheelRot = new THREE.Euler(0, Math.PI / 2, 0);
      const wheelQ = new THREE.Quaternion().setFromEuler(wheelRot);
      const wheelScale = new THREE.Vector3(1, 1, 1);
      torus.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(0, wheelY, wheelZ), wheelQ, wheelScale));
      buckets.steel.push(torus);
      const hub = new THREE.CylinderGeometry(0.42, 0.42, 0.5, 18);
      hub.rotateZ(Math.PI / 2);
      hub.translate(0, wheelY, wheelZ);
      buckets.dark.push(hub);
      for (let s = 0; s < 10; s++) {
        const a = s * Math.PI * 2 / 10;
        const y = wheelY + Math.sin(a) * 1.48, z = wheelZ + Math.cos(a) * 1.48;
        addRodPart(buckets.steel, [0, wheelY, wheelZ], [0, y, z], 0.065);
      }
      b('dark', [1.0, 0.9, 1.35], [2.5, wheelY - 0.95, wheelZ]);
      b('accent', [1.15, 0.12, 1.5], [2.5, wheelY - 0.42, wheelZ]);
      for (const [kind, parts] of Object.entries(buckets)) {
        if (!parts.length) continue;
        const mesh = new THREE.Mesh(merge(parts), M[kind]);
        mesh.castShadow = kind !== 'glass'; mesh.receiveShadow = true; station.add(mesh);
      }
    };
    buildTerminal(nodes[0], spans[0], -1);
    buildTerminal(nodes[nodes.length - 1], spans[spans.length - 1], 1);

    // Moving cabins/chairs follow the haul-rope loop. Each part is instanced and updated together.
    let anim = null, chairs = 0, rideData = null;
    if (CHAIR_TYPES.has(lift.type)) {
      const loop = [...up];
      const arc = (c, sign, direction) => {
        for (let k = 1; k < 9; k++) {
          const f = Math.PI * k / 9;
          loop.push({
            x: c.x - c.dz * HG * Math.cos(f) * sign + c.dx * direction * HG * Math.sin(f),
            y: c.y,
            z: c.z + c.dx * HG * Math.cos(f) * sign + c.dz * direction * HG * Math.sin(f)
          });
        }
      };
      arc(C[C.length - 1], 1, 1);
      for (let i = dn.length - 1; i >= 0; i--) loop.push(dn[i]);
      arc(C[0], -1, -1); loop.push(up[0]);
      const cum = [0];
      for (let i = 1; i < loop.length; i++) cum.push(cum[i - 1] + Math.hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y, loop[i].z - loop[i - 1].z));
      const upLength = up.reduce((sum, p, i) => i ? sum + Math.hypot(p.x - up[i - 1].x, p.y - up[i - 1].y, p.z - up[i - 1].z) : 0, 0);
      const cabin = lift.type === 'gondola' || lift.type === 'cable_car';
    const match = String(lift.name || '').match(/\b(2|3|4|6|8)[ -]?(?:person|seat|pack)\b/i);
    const rawSeats = Number(lift.seats ?? lift.chair_capacity ?? match?.[1] ?? 4);
    const seats = Math.max(2, Math.min(8, Number.isFinite(rawSeats) ? Math.round(rawSeats) : 4));
    const chairTemplates = templatesForSeats(seats);
      const spacing = cabin ? 48 : lift.detachable ? 16 : 14;
      const n = Math.max(2, Math.floor(cum[cum.length - 1] / spacing)), total = cum[cum.length - 1];
      const bubbleChair = !cabin && !!lift.bubble;
      const meshes = cabin ? [
        new THREE.InstancedMesh(TEMPLATES.cabinBody, M.cabin, n),
        new THREE.InstancedMesh(TEMPLATES.cabinGlass, M.glass, n),
        new THREE.InstancedMesh(TEMPLATES.cabinTrim, M.steelDark, n)
      ] : [
        new THREE.InstancedMesh(chairTemplates.chairFrame, M.chair, n),
        new THREE.InstancedMesh(chairTemplates.chairPads, M.cushion, n),
        ...(bubbleChair ? [new THREE.InstancedMesh(TEMPLATES.bubble, M.bubble, n)] : [])
      ];
      for (const mesh of meshes) { mesh.frustumCulled = false; mesh.castShadow = true; group.add(mesh); }
      chairs = n;
      let phase = 0;
      const bubbleDummy = new THREE.Object3D();
      const place = () => {
        for (let i = 0; i < n; i++) {
          const p = segPoint(cum, loop, (phase + i * total / n) % total);
          this.dummy.position.set(p.x, p.y, p.z);
          this.dummy.rotation.set(0, Math.atan2(-p.dx, -p.dz) + Math.PI, 0);
          this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
          for (const mesh of meshes) {
            if (mesh.geometry === TEMPLATES.bubble) {
              bubbleDummy.position.set(p.x, p.y - 1.35, p.z);
              bubbleDummy.rotation.set(0, Math.atan2(p.dx, p.dz) + Math.PI, 0);
              bubbleDummy.scale.set(Math.max(1.28, seats * 0.30), 0.95, 0.92);
              bubbleDummy.updateMatrix();
              mesh.setMatrixAt(i, bubbleDummy.matrix);
            } else {
              mesh.setMatrixAt(i, this.dummy.matrix);
            }
          }
        }
        for (const mesh of meshes) mesh.instanceMatrix.needsUpdate = true;
      };
      place();
      const baseSpeed = Number.isFinite(lift.speed) && lift.speed > 0 ? lift.speed : 2.3;
      rideData = {
        loop, cum, total, upLength, count: n, baseSpeed, speed: baseSpeed * this.speedMultiplier, cabin, seats,
        phase: 0,
        baseX: nodes[0].x, baseZ: nodes[0].z,
        boardZone: Math.max(22, total / n * 1.7)
      };
      anim = dt => {
        // Advance on every rendered frame; throttling to 30 Hz made chairs visibly step.
        phase = (phase + baseSpeed * this.speedMultiplier * Math.min(Math.max(dt, 0), 0.1)) % total;
        rideData.phase = phase;
        rideData.speed = baseSpeed * this.speedMultiplier;
        place();
      };
    }

    let minClear = 1e9;
    for (const sp of spans) for (let k = 0; k <= 12; k++) {
      const u = k / 12;
      const g = T.getHeight(sp.a.x + (sp.b.x - sp.a.x) * u, sp.a.z + (sp.b.z - sp.a.z) * u);
      if (g !== undefined) minClear = Math.min(minClear, cableY(sp, u) - g);
    }
    return {
      group, anim, ride: rideData,
      debug: { flipped, towers: nodes.length - 2, chairs, minClear, spans: spans.length, length: spans.reduce((s, sp) => s + sp.len, 0) }
    };
  }


  // Find a chair/cabin moving uphill through the lower terminal loading zone.
  findBoardableChair(position) {
    let best = null, bestDistance = Infinity;
    for (const item of this.items) {
      const ride = item.ride;
      if (!ride || !item.obj) continue;
      if (Math.hypot(position.x - ride.baseX, position.z - ride.baseZ) > 30) continue;
      for (let i = 0; i < ride.count; i++) {
        const distanceAlong = (ride.phase + i * ride.total / ride.count) % ride.total;
        if (distanceAlong > ride.boardZone) continue;
        const p = segPoint(ride.cum, ride.loop, distanceAlong);
        const distance = Math.hypot(position.x - p.x, position.z - p.z);
        if (distance < 24 && distance < bestDistance) {
          bestDistance = distance;
          best = { item, chairIndex: i };
        }
      }
    }
    return best;
  }

  // Pose follows the exact same loop and phase used to position the rendered chair.
  getRidePose(rideHandle) {
    const ride = rideHandle?.item?.ride;
    if (!ride) return null;
    const s = (ride.phase + rideHandle.chairIndex * ride.total / ride.count) % ride.total;
    const p = segPoint(ride.cum, ride.loop, s);
    const topStart = ride.upLength;
    const nearTop = s >= topStart - 8 && s <= topStart + 23;
    return {
      x: p.x,
      y: p.y - (ride.cabin ? 2.95 : 2.55),
      z: p.z,
      heading: Math.atan2(p.dx, -p.dz) + Math.PI,
      speed: ride.baseSpeed * this.speedMultiplier,
      seats: ride.seats,
      cabin: ride.cabin,
      canExit: nearTop
    };
  }

  animate(dt) {
    const step = Math.min(Math.max(dt, 0), 0.1);
    for (const it of this.items) it.anim?.(step);
  }

  stats() {
    const built = this.items.filter(i => i.obj);
    return 'lifts ' + built.length + '/' + this.items.length + ', speed ' + this.speedMode + ', towers ' +
      built.reduce((sum, i) => sum + (i.debug?.towers || 0), 0);
  }
}
