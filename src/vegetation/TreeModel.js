// Procedural snow-dusted conifer, unit size: 1 tall, 1 wide at the base, base at y = 0.
// Detail 0-2 are progressively lighter 3D trees; detail 3 uses crossed textured silhouette cards.
import * as THREE from 'three';

const GREEN = [0.06, 0.17, 0.10], SNOW = [0.80, 0.87, 0.92], BARK = [0.25, 0.17, 0.12];

export function makeConifer(detail) {
  const tiers = [16, 7, 4, 2][detail], seg = [18, 10, 7, 5][detail], parts = [];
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


// A transparent, detailed conifer silhouette used for distant trees.
// Generated locally so the forest does not depend on a remote image request.
export function makeTreeBillboardTexture(detail = 0) {
  // All versions keep the same silhouette, branch layout, and palette. Only micro-detail
  // and source resolution decrease, which makes the LOD transitions hard to spot.
  const levels = [
    { size: 512, sideBranches: 9, needles: 48, snow: 5 },
    { size: 384, sideBranches: 6, needles: 24, snow: 3 },
    { size: 192, sideBranches: 2, needles: 7, snow: 1 },
    { size: 96, sideBranches: 0, needles: 0, snow: 0 }
  ];
  const quality = levels[Math.max(0, Math.min(levels.length - 1, detail | 0))];
  const canvas = document.createElement('canvas');
  canvas.width = quality.size;
  canvas.height = quality.size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create tree billboard texture');
  const pixelScale = quality.size / 512;
  ctx.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);

  let seed = 90417;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const cx = 256;

  // Trunk first so the lower stem shows naturally through gaps in the branches.
  const trunk = ctx.createLinearGradient(246, 0, 266, 0);
  trunk.addColorStop(0, '#392d22');
  trunk.addColorStop(0.5, '#76563a');
  trunk.addColorStop(1, '#2b251f');
  ctx.fillStyle = trunk;
  ctx.beginPath();
  ctx.moveTo(248, 505);
  ctx.lineTo(251, 78);
  ctx.lineTo(261, 78);
  ctx.lineTo(266, 505);
  ctx.closePath();
  ctx.fill();

  // Keep the main bough silhouette consistent; distant LODs remove fine detail and use
  // much smaller textures, so transitions are gradual without wasting fill-rate.
  for (let i = 0; i < 18; i++) {
    const t = i / 17;
    const y = 22 + i * 26;
    const spread = 7 + 224 * Math.pow(t, 0.9);
    const depth = 30 + 7 * t;
    const shade = random();
    const foliage = ctx.createLinearGradient(cx - spread, y - 15, cx + spread, y + depth);
    foliage.addColorStop(0, shade < 0.5 ? '#112f22' : '#173a29');
    foliage.addColorStop(0.30, '#2d6040');
    foliage.addColorStop(0.58, shade < 0.5 ? '#315d3d' : '#3b7048');
    foliage.addColorStop(1, '#10291e');

    ctx.beginPath();
    ctx.moveTo(cx, y - 20);
    ctx.lineTo(cx - spread * 0.20, y - 4);
    ctx.lineTo(cx - spread * 0.58, y + 2);
    ctx.lineTo(cx - spread, y + 17 + random() * 3);
    ctx.lineTo(cx - spread * 0.76, y + 16);
    ctx.lineTo(cx - spread * 0.88, y + 29);
    ctx.lineTo(cx - spread * 0.43, y + 25);
    ctx.lineTo(cx, y + depth);
    ctx.lineTo(cx + spread * 0.43, y + 25);
    ctx.lineTo(cx + spread * 0.88, y + 29);
    ctx.lineTo(cx + spread * 0.76, y + 16);
    ctx.lineTo(cx + spread, y + 17 + random() * 3);
    ctx.lineTo(cx + spread * 0.58, y + 2);
    ctx.lineTo(cx + spread * 0.20, y - 4);
    ctx.closePath();
    ctx.fillStyle = foliage;
    ctx.fill();
    ctx.strokeStyle = 'rgba(5, 22, 14, 0.72)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Draw fewer fine side branches at each lower-detail level, but consume the same
    // deterministic random values so all versions keep identical major branch placement.
    for (const side of [-1, 1]) {
      for (let branch = 0; branch < 9; branch++) {
        const u = 0.16 + branch * 0.085 + random() * 0.025;
        const x = cx + side * spread * u;
        const by = y + 2 + random() * 18;
        const len = 5 + spread * (0.035 + random() * 0.04);
        const rise = 2 + random() * 5;
        const drop = 2 + random() * 3;
        const color = random() < 0.5 ? 'rgba(77, 125, 79, 0.9)' : 'rgba(9, 34, 23, 0.88)';
        const lineWidth = 1.4 + random() * 2.2;
        if (branch < quality.sideBranches) {
          ctx.beginPath();
          ctx.moveTo(x, by);
          ctx.lineTo(x + side * len, by - rise);
          ctx.lineTo(x + side * len * 0.68, by + drop);
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }
    }

    // Fine needles are the first detail removed as the tree gets farther away.
    for (let j = 0; j < 48; j++) {
      const side = random() < 0.5 ? -1 : 1;
      const along = 0.12 + random() * 0.80;
      const x = cx + side * spread * along;
      const yy = y + 2 + random() * 23;
      const len = 3 + random() * (5 + spread * 0.045);
      const tip = 2 + random() * 5;
      const color = random() < 0.5 ? 'rgba(91, 139, 86, 0.78)' : 'rgba(12, 37, 25, 0.82)';
      const lineWidth = 0.8 + random() * 1.7;
      if (j < quality.needles) {
        ctx.beginPath();
        ctx.moveTo(x, yy);
        ctx.lineTo(x + side * len, yy - tip);
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      }
    }

    // Snow flecks stay in the same places, but become sparser at distance.
    if (i > 2) {
      for (let j = 0; j < 5; j++) {
        const side = random() < 0.5 ? -1 : 1;
        const along = 0.18 + random() * 0.65;
        const x = cx + side * spread * along;
        const yy = y + random() * 8;
        const length = 4 + random() * 13;
        const rise = 1.5 + random() * 2.5;
        const lineWidth = 1.2 + random() * 1.5;
        if (j < quality.snow) {
          ctx.beginPath();
          ctx.moveTo(x, yy);
          ctx.lineTo(x + side * length, yy - rise);
          ctx.strokeStyle = 'rgba(207, 222, 218, 0.66)';
          ctx.lineWidth = lineWidth;
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.max(1, 4 - (detail | 0));
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// Two crossed vertical quads keep the far forest readable from changing camera angles.
export function makeTreeBillboardGeometry() {
  const positions = [];
  const uvs = [];
  const colors = [];
  const indices = [];
  const angles = [0, Math.PI / 3, (2 * Math.PI) / 3];

  // Three crossed cards avoid the thin, flat look of a single billboard at oblique angles.
  for (const angle of angles) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const base = positions.length / 3;
    const corners = [
      [-0.5, 0, 0, 0, 0],
      [ 0.5, 0, 0, 1, 0],
      [ 0.5, 1, 0, 1, 1],
      [-0.5, 1, 0, 0, 1]
    ];
    for (const [x, y, z, u, v] of corners) {
      positions.push(x * c + z * s, y, -x * s + z * c);
      uvs.push(u, v);
      colors.push(1, 1, 1);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}
