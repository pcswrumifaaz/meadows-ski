// Procedural snow-dusted conifer, unit size: 1 tall, 1 wide at the base, base at y = 0.
// Detail 0-2 are progressively lighter 3D trees; detail 3 uses crossed textured silhouette cards.
import * as THREE from 'three';

const GREEN = [0.06, 0.17, 0.10], SNOW = [0.80, 0.87, 0.92], BARK = [0.25, 0.17, 0.12];

export function makeConifer(detail) {
  const tiers = [10, 7, 4, 2][detail], seg = [14, 10, 7, 5][detail], parts = [];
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
export function makeTreeBillboardTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 384;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create tree billboard texture');

  const cx = 96;
  // Main irregular evergreen silhouette.
  const foliage = ctx.createLinearGradient(28, 0, 164, 0);
  foliage.addColorStop(0, '#173d2a');
  foliage.addColorStop(0.34, '#286044');
  foliage.addColorStop(0.68, '#39754a');
  foliage.addColorStop(1, '#173d2a');
  const edge = [];
  for (let i = 0; i <= 42; i++) {
    const y = 12 + i * 8.35;
    const t = i / 42;
    const radius = 5 + 82 * Math.pow(t, 0.88);
    const jag = (Math.sin(i * 2.37) * 3.2 + Math.sin(i * 0.91) * 2.1) * (0.25 + t);
    edge.push([cx + radius + jag, y]);
  }
  ctx.beginPath();
  ctx.moveTo(cx, 8);
  for (const p of edge) ctx.lineTo(p[0], p[1]);
  for (let i = edge.length - 1; i >= 0; i--) ctx.lineTo(2 * cx - edge[i][0], edge[i][1]);
  ctx.closePath();
  ctx.fillStyle = foliage;
  ctx.fill();

  // Individual overlapping boughs give the silhouette a less geometric outline.
  for (let i = 0; i < 11; i++) {
    const t = i / 11;
    const y = 30 + i * 29;
    const w = 10 + t * 69;
    const h = 34 + t * 9;
    const shade = i % 2 ? '#28583a' : '#326b43';
    ctx.fillStyle = shade;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx, y - 8);
      ctx.lineTo(cx + side * w * 0.38, y + h * 0.34);
      ctx.lineTo(cx + side * w, y + h * 0.72);
      ctx.lineTo(cx + side * w * 0.70, y + h * 0.76);
      ctx.lineTo(cx + side * w * 0.42, y + h * 0.64);
      ctx.lineTo(cx, y + h);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Fine branch highlights and restrained snow on upper-facing boughs.
  for (let i = 0; i < 17; i++) {
    const t = i / 17;
    const y = 29 + i * 19;
    const w = 7 + t * 70;
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.2 + t * 1.3;
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(207,226,220,0.68)' : 'rgba(100,151,103,0.52)';
    ctx.beginPath();
    ctx.moveTo(cx, y);
    ctx.lineTo(cx - w * 0.48, y + 9 + t * 3);
    ctx.moveTo(cx, y);
    ctx.lineTo(cx + w * 0.48, y + 9 + t * 3);
    ctx.stroke();
  }

  // Brown trunk remains visible through the lower branches.
  ctx.fillStyle = '#594331';
  ctx.fillRect(cx - 4, 294, 8, 78);
  ctx.fillStyle = 'rgba(196,219,218,0.72)';
  ctx.fillRect(cx - 4, 294, 2, 62);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

// Two crossed vertical quads keep the far forest readable from changing camera angles.
export function makeTreeBillboardGeometry() {
  const positions = [
    -0.5, 0, 0,   0.5, 0, 0,   0.5, 1, 0,  -0.5, 1, 0,
     0, 0,-0.5,     0, 0, 0.5,   0, 1, 0.5,   0, 1,-0.5
  ];
  const uvs = [
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1
  ];
  const colors = new Array(8).fill(1).flatMap(v => [v, v, v]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}
