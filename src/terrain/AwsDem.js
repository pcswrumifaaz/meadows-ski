// Fast terrain source: static Terrarium PNG tiles (Web Mercator) from AWS S3, sampled onto our world grid.
// Data: USGS 3DEP ~10 m (3 m in select areas) via Mapzen Terrain Tiles. Attribution: USGS 3DEP, Mapzen/Tilezen.
// Same output contract as DemClient.fetchTile: Float32Array(N*N), meters, row 0 = north, col 0 = west.
import { worldToLatLon } from '../core/coords.js';
import { N, despike } from './tileGeom.js';

const BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const MAX_Z = 15;

export const zoomFor = (cell, lat) =>
  Math.max(0, Math.min(MAX_Z, Math.ceil(Math.log2(156543.03392 * Math.cos(lat * Math.PI / 180) / cell))));
const lonToX = (lon, z) => (lon + 180) / 360 * 256 * 2 ** z;
const latToY = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };

/** Pure: which Mercator pixels/tiles a world tile needs. X[c], Y[r] are fractional pixel-center coordinates. */
export function planGrid(size, i, j) {
  const nw = worldToLatLon(i * size, j * size), se = worldToLatLon((i + 1) * size, (j + 1) * size);
  const z = zoomFor(size / (N - 1), nw.lat), X = new Float64Array(N), Y = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const f = k / (N - 1);
    X[k] = lonToX(nw.lon + (se.lon - nw.lon) * f, z) - 0.5;
    Y[k] = latToY(nw.lat + (se.lat - nw.lat) * f, z) - 0.5;
  }
  return { z, X, Y, tx0: Math.floor(Math.floor(X[0]) / 256), tx1: Math.floor((Math.floor(X[N - 1]) + 1) / 256),
           ty0: Math.floor(Math.floor(Y[0]) / 256), ty1: Math.floor((Math.floor(Y[N - 1]) + 1) / 256) };
}

/** Pure: bilinear-sample the plan from getTile(z,tx,ty) -> Float32Array(65536). */
export function sampleGrid(plan, getTile) {
  const { z, X, Y } = plan, out = new Float32Array(N * N);
  const px = (ix, iy) => getTile(z, ix >> 8, iy >> 8)[(iy & 255) * 256 + (ix & 255)];
  for (let r = 0; r < N; r++) {
    const y0 = Math.floor(Y[r]), fy = Y[r] - y0;
    for (let c = 0; c < N; c++) {
      const x0 = Math.floor(X[c]), fx = X[c] - x0;
      out[r * N + c] = (px(x0, y0) * (1 - fx) + px(x0 + 1, y0) * fx) * (1 - fy) + (px(x0, y0 + 1) * (1 - fx) + px(x0 + 1, y0 + 1) * fx) * fy;
    }
  }
  return out;
}

function decode(url) { // Terrarium: elevation = R*256 + G + B/256 - 32768
  return new Promise((res, rej) => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => rej(new Error('tile timeout ' + url)), 20000);
    img.onerror = () => { clearTimeout(timer); rej(new Error('tile failed ' + url)); };
    img.onload = () => {
      clearTimeout(timer);
      const cv = document.createElement('canvas'); cv.width = cv.height = 256;
      const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
      for (let p = 0; p < 65536; p++) h[p] = d[p * 4] * 256 + d[p * 4 + 1] + d[p * 4 + 2] / 256 - 32768;
      res(h);
    };
    img.src = url;
  });
}

const cache = new Map(); // "z/x/y" -> Promise<Float32Array>, shared so neighboring world tiles reuse downloads
function loadTile(z, x, y) {
  const k = `${z}/${x}/${y}`; let p = cache.get(k);
  if (!p) {
    p = decode(`${BASE}/${k}.png`); cache.set(k, p);
    p.catch(() => cache.delete(k));
    if (cache.size > 200) cache.delete(cache.keys().next().value);
  }
  return p;
}

export async function fetchTile(size, i, j) {
  const plan = planGrid(size, i, j), jobs = [], keys = [];
  for (let x = plan.tx0; x <= plan.tx1; x++) for (let y = plan.ty0; y <= plan.ty1; y++) { keys.push(`${x},${y}`); jobs.push(loadTile(plan.z, x, y)); }
  const have = new Map(); (await Promise.all(jobs)).forEach((t, n) => have.set(keys[n], t));
  const out = sampleGrid(plan, (z, x, y) => have.get(`${x},${y}`));
  despike(out, N, Math.max(6, 2.5 * size / (N - 1))); // remove needles (bad pixels / towers in the source)
  return out;
}
