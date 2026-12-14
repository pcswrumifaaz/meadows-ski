
import * as THREE from 'three';

// Four conifer detail levels:
// 0 = detailed, 1 = medium, 2 = low, 3 = very low.

const GREEN = [0.06, 0.17, 0.10];
const SNOW = [0.80, 0.87, 0.92];
const BARK = [0.25, 0.17, 0.12];

export function makeConifer(detail) {
  const tiers = [5, 3, 2, 1][detail];
  const seg = [9, 7, 5, 4][detail];
  const parts = [];

  for (let t = 0; t < tiers; t++) {
    const f = t / tiers;
    const baseY = 0.10 + 0.70 * f;

    const apexY = t === tiers - 1
      ? 1
      : Math.min(1, baseY + 0.34 + 0.10 * (1 - f));

    const r = 0.5 * (1 - 0.80 * f);

    const g = new THREE.ConeGeometry(
      r,
      apexY - baseY,
      seg,
      1,
      true
    );

    g.translate(0, (apexY + baseY) / 2, 0);

    parts.push({
      g,
      mid: (apexY + baseY) / 2,
      hi: SNOW,
      lo: GREEN
    });
  }

  // Only the closest LOD needs a trunk.
  if (detail === 0) {
    const g = new THREE.CylinderGeometry(
      0.03, 0.045, 0.16, 6
    );

    g.translate(0, 0.08, 0);

    parts.push({
      g,
      mid: 1e9,
      hi: BARK,
      lo: BARK
    });
  }

  const area2 = (P, a, b, c) => {
    const ux = P.getX(b) - P.getX(a);
    const uy = P.getY(b) - P.getY(a);
    const uz = P.getZ(b) - P.getZ(a);

    const vx = P.getX(c) - P.getX(a);
    const vy = P.getY(c) - P.getY(a);
    const vz = P.getZ(c) - P.getZ(a);

    return Math.hypot(
      uy * vz - uz * vy,
      uz * vx - ux * vz,
      ux * vy - uy * vx
    );
  };

  let nv = 0;
  let ni = 0;

  for (const p of parts) {
    nv += p.g.attributes.position.count;
    ni += p.g.index.count;
  }

  const pos = new Float32Array(nv * 3);
  const nor = new Float32Array(nv * 3);
  const col = new Float32Array(nv * 3);
  const idx = new Uint32Array(ni);

  let vo = 0;
  let io = 0;

  for (const p of parts) {
    const P = p.g.attributes.position;
    const Nn = p.g.attributes.normal;
    const I = p.g.index;

    for (let v = 0; v < P.count; v++) {
      const k = (vo + v) * 3;

      pos[k] = P.getX(v);
      pos[k + 1] = P.getY(v);
      pos[k + 2] = P.getZ(v);

      nor[k] = Nn.getX(v);
      nor[k + 1] = Nn.getY(v);
      nor[k + 2] = Nn.getZ(v);

      col.set(
        P.getY(v) > p.mid ? p.hi : p.lo,
        k
      );
    }

    for (let i = 0; i < I.count; i += 3) {
      const a = I.getX(i);
      const b = I.getX(i + 1);
      const c = I.getX(i + 2);

      if (area2(P, a, b, c) < 1e-9) continue;

      idx[io++] = a + vo;
      idx[io++] = b + vo;
      idx[io++] = c + vo;
    }

    vo += P.count;
    p.g.dispose();
  }

  const geo = new THREE.BufferGeometry();

  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(pos, 3)
  );

  geo.setAttribute(
    'normal',
    new THREE.BufferAttribute(nor, 3)
  );

  geo.setAttribute(
    'color',
    new THREE.BufferAttribute(col, 3)
  );

  geo.setIndex(
    new THREE.BufferAttribute(idx.slice(0, io), 1)
  );

  geo.computeBoundingSphere();

  return geo;
}
