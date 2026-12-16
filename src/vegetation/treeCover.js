// FAST tree placement from coarse (about 2 m) aerial imagery: measures canopy cover per 8 m cell and scatters trees inside covered cells
// at a realistic density. Stands, glades, runs and lift lines come out in their real places; individual trees are placed at random
// spots within the real cover (seeded, so repeatable). bands = [R,G,B,NIR] on a grid with sample (r,c) at (c*cell, r*cell) meters.
export const COVER_DEFAULTS = { ndvi: 0.30, ndviMax: 1.01, dark: 75, nir: 55, rMin: 2.4 }; // rMin = typical crown radius here
const MIN_COVER = 0.2;

function rng(a, b, c, d) { // small seeded generator (mulberry32 on a hash of the cell)
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2147483629) + Math.imul(d, 40503)) | 0;
  return () => { h = (h + 0x6D2B79F5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function placeTrees(bands, n, cell, opt = {}, bi = 0, bj = 0) {
  const o = { ...COVER_DEFAULTS, ...opt }, [R, G, B, NIR] = bands, g = Math.max(2, Math.round(8 / cell)), cells = Math.floor((n - 1) / g), out = [];
  const area = (g * cell) ** 2, rMean = o.rMin;
  for (let gr = 0; gr < cells; gr++) for (let gc = 0; gc < cells; gc++) {
    let cnt = 0;
    for (let dr = 0; dr < g; dr++) for (let dc = 0; dc < g; dc++) {
      const k = (gr * g + dr) * n + gc * g + dc;
      const nd = (NIR[k] - R[k]) / (NIR[k] + R[k] + 1e-6);
      if (nd > o.ndvi && nd < o.ndviMax && (R[k] + G[k] + B[k]) / 3 < o.dark && NIR[k] > o.nir) cnt++;
    }
    const cover = cnt / (g * g); if (cover < MIN_COVER) continue;
    const rand = rng(gc, gr, bi, bj), expect = cover * area / (Math.PI * rMean * rMean) * 1.15; let m = Math.floor(expect); if (rand() < expect - m) m++;
    for (let i = 0; i < m; i++) out.push({ x: (gc + rand()) * g * cell, z: (gr + rand()) * g * cell, r: rMean * (0.55 + 0.9 * rand()) });
  }
  return out;
}
