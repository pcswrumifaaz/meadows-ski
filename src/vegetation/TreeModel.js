// Procedural snow-dusted conifer, unit size: 1 tall, 1 wide at the base, base at y = 0.
// detail 0 = stacked tiers + trunk (~70 tris), 1 = 3 tiers (~21), 2 = 2 tiers (~10).
import * as THREE from 'three';

const GREEN = [0.06, 0.17, 0.10], SNOW = [0.80, 0.87, 0.92], BARK = [0.25, 0.17, 0.12];

export function makeConifer(detail) {
  const tiers = [5, 3, 2, 1][detail], seg = [9, 7, 5, 3][detail], parts = [];
  for (let t = 0; t < tiers; t++) {
    const f = t / tiers, baseY = 0.10 + 0.70 * f, apexY = t === tiers - 1 ? 1 : Math.min(1, baseY + 0.34 + 0.10 * (1 - f)), r = 0.5 * (1 - 0.80 * f);
    const g = new THREE.ConeGeometry(r, apexY - baseY, seg, 1, true);
    g.translate(0, (apexY + baseY) / 2, 0);
    parts.push({ g, mid: (apexY + baseY) / 2, hi: SNOW, lo: GREEN });
  }
  if (detail === 0) { const g = new THREE.CylinderGeometry(0.03, 0.045, 0.16, 6); g.translate(0, 0.08, 0); parts.push({ g, mid: 1e9, hi: BARK, lo: BARK }); }
  // merge by hand: positions, normals, per-vertex colors (snow on the upper half of each tier, green below)
  // (cone geometry contains zero-area triangles at the apex; they are dropped here)
  const area2 = (P, a, b, c) => { const ux = P.getX(b) - P.getX(a), uy = P.getY(b) - P.getY(a), uz = P.getZ(b) - P.getZ(a), vx = P.getX(c) - P.getX(a), vy = P.getY(c) - P.getY(a), vz = P.getZ(c) - P.getZ(a);
    return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); };
  let nv = 0, ni = 0; for (const p of parts) { nv += p.g.attributes.position.count; ni += p.g.index.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), idx = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const p of parts) {
    const P = p.g.attributes.position, Nn = p.g.attributes.normal, I = p.g.index;
    for (let v = 0; v < P.count; v++) {
      pos.set([P.getX(v), P.getY(v), P.getZ(v)], (vo + v) * 3); nor.set([Nn.getX(v), Nn.getY(v), Nn.getZ(v)], (vo + v) * 3);
      col.set(P.getY(v) > p.mid ? p.hi : p.lo, (vo + v) * 3);
    }
    for (let i = 0; i < I.count; i += 3) {
      const a = I.getX(i), b = I.getX(i + 1), c = I.getX(i + 2);
      if (area2(P, a, b, c) < 1e-9) continue;
      idx[io++] = a + vo; idx[io++] = b + vo; idx[io++] = c + vo;
    }
    vo += P.count; p.g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(new THREE.BufferAttribute(idx.slice(0, io), 1));
  return geo;
}
