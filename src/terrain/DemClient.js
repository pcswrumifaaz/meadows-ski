// Fetches one DEM tile from USGS 3DEP (streamed) and caches it in IndexedDB.
// Returns Float32Array(N*N), meters (NAVD88), row-major, row 0 = north edge, col 0 = west edge.
import { fromArrayBuffer } from 'geotiff';
import { CONFIG } from '../core/config.js';
import { N, planRequest, resample } from './tileGeom.js';
export { N };

const URL_BASE = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';
const o = CONFIG.origin;

let dbp;
function db() {
  if (!dbp) dbp = new Promise(res => {
    try {
      const r = indexedDB.open('meadows-dem', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('tiles');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
async function cacheGet(k) {
  const d = await db(); if (!d) return null;
  return new Promise(res => {
    try { const q = d.transaction('tiles').objectStore('tiles').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }
    catch { res(null); }
  });
}
async function cachePut(k, buf) {
  const d = await db(); if (!d) return;
  try { d.transaction('tiles', 'readwrite').objectStore('tiles').put(buf, k); } catch { /* cache is optional */ }
}

export async function fetchTile(size, i, j) {
  const key = `v2_${o.lat},${o.lon}_${size}_${i}_${j}`; // v2: old cached tiles were misplaced, never reuse
  const hit = await cacheGet(key);
  if (hit) return new Float32Array(hit);

  const plan = planRequest(size, i, j);
  const url = URL_BASE + '?' + new URLSearchParams({
    bbox: plan.bbox.join(','), bboxSR: 4326, imageSR: 4326, size: `${plan.cols},${N}`,
    format: 'tiff', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation', f: 'image',
  });

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !ct.includes('tif')) throw new Error(`HTTP ${r.status} ${ct} ${(await r.text()).slice(0, 120)}`);
    const img = await (await fromArrayBuffer(await r.arrayBuffer())).getImage();
    if (img.getWidth() !== plan.cols || img.getHeight() !== N) throw new Error(`unexpected size ${img.getWidth()}x${img.getHeight()}`);
    const raw = Float32Array.from((await img.readRasters())[0]);
    let sum = 0, n = 0;
    for (const v of raw) if (v > -1000 && v < 9000) { sum += v; n++; }
    if (!n) throw new Error('tile has no valid data');
    for (let k = 0; k < raw.length; k++) if (!(raw[k] > -1000 && raw[k] < 9000)) raw[k] = sum / n; // fill nodata
    const out = resample(raw, plan);
    cachePut(key, out.buffer.slice(0));
    return out;
  } finally { clearTimeout(timer); }
}
