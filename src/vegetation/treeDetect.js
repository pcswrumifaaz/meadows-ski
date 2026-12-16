// Pure tree-crown detector for aerial imagery (red, green, blue, near-infrared) on a regular grid.
// Crown pixels = vegetated (NDVI), dark in visible light, and not in shadow (NIR still bright).
// Tree centers = local maxima of the distance transform of the crown mask; radius = inscribed radius.
export const DEFAULTS = { ndvi: 0.30, dark: 85, nir: 55, rMin: 1.25 };

function erode(m, n) {
  const o = new Uint8Array(n * n);
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) { const k = r * n + c;
    o[k] = m[k] && m[k - 1] && m[k + 1] && m[k - n] && m[k + n] && m[k - n - 1] && m[k - n + 1] && m[k + n - 1] && m[k + n + 1] ? 1 : 0; }
  return o;
}
function dilate(m, n) {
  const o = new Uint8Array(n * n);
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) { const k = r * n + c;
    o[k] = m[k] || m[k - 1] || m[k + 1] || m[k - n] || m[k + n] || m[k - n - 1] || m[k - n + 1] || m[k + n - 1] || m[k + n + 1] ? 1 : 0; }
  return o;
}
function chamfer(mask, n) { // 3-4 chamfer distance (pixels) to the nearest background pixel; image border counts as background
  const d = new Float32Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) d[r * n + c] = mask[r * n + c] && r > 0 && c > 0 && r < n - 1 && c < n - 1 ? 1e9 : 0;
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) { const k = r * n + c; if (!d[k]) continue;
    d[k] = Math.min(d[k], d[k - 1] + 3, d[k - n] + 3, d[k - n - 1] + 4, d[k - n + 1] + 4); }
  for (let r = n - 2; r > 0; r--) for (let c = n - 2; c > 0; c--) { const k = r * n + c; if (!d[k]) continue;
    d[k] = Math.min(d[k], d[k + 1] + 3, d[k + n] + 3, d[k + n + 1] + 4, d[k + n - 1] + 4); }
  for (let k = 0; k < d.length; k++) d[k] /= 3;
  return d;
}

/** bands = [R,G,B,NIR] (0..255) as Float32Array(n*n), sample (r,c) at meters (c*cell, r*cell). Returns [{x,z,r}] in meters. */
export function detectTrees(bands, n, cell, opt = {}) {
  const o = { ...DEFAULTS, ...opt }, [R, G, B, NIR] = bands;
  let mask = new Uint8Array(n * n);
  for (let k = 0; k < mask.length; k++) {
    const nd = (NIR[k] - R[k]) / (NIR[k] + R[k] + 1e-6);
    mask[k] = nd > o.ndvi && (R[k] + G[k] + B[k]) / 3 < o.dark && NIR[k] > o.nir ? 1 : 0;
  }
  mask = dilate(erode(mask, n), n); // opening: drops speckles under 3 px
  const d = chamfer(mask, n), rMinPx = o.rMin / cell, cands = [];
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) { const k = r * n + c, v = d[k];
    if (v >= rMinPx && v >= d[k - 1] && v >= d[k + 1] && v >= d[k - n] && v >= d[k + n] && v >= d[k - n - 1] && v >= d[k - n + 1] && v >= d[k + n - 1] && v >= d[k + n + 1]) cands.push(k); }
  cands.sort((a, b) => d[b] - d[a]);
  const G_ = 24, grid = new Map(), out = [];
  for (const k of cands) {
    const c = k % n, r = (k / n) | 0, v = d[k], gx = (c / G_) | 0, gy = (r / G_) | 0; let ok = true;
    for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1 && ok; dx++)
      for (const a of grid.get((gy + dy) * 4096 + gx + dx) || []) if (Math.hypot(c - a.c, r - a.r) < 0.6 * (v + a.v)) { ok = false; break; }
    if (!ok) continue;
    const key = gy * 4096 + gx; (grid.get(key) || grid.set(key, []).get(key)).push({ c, r, v });
    out.push({ x: c * cell, z: r * cell, r: v * cell });
  }
  return out;
}
