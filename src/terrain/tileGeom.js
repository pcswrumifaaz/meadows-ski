// Pure tile geometry (no network). Plans a USGS request whose bbox and pixel grid are exactly
// square in degrees, so the server never has to adjust the extent, then resamples to the
// tile's exact N x N world-meter grid.
import { worldToLatLon } from '../core/coords.js';

export const N = 257; // samples per tile edge (256 cells + shared edge)

export const planRequest = (size, i, j, n = N) => planArea(i * size, j * size, size, n);

/** Request plan for any square world area (x0,z0 = north-west corner in meters, size in meters, n samples per edge). */
export function planArea(x0, z0, size, n = N) {
  const nw = worldToLatLon(x0, z0), se = worldToLatLon(x0 + size, z0 + size);
  const py = (nw.lat - se.lat) / (n - 1);              // degrees per pixel, both axes (square pixels)
  const cols = Math.ceil((se.lon - nw.lon) / py) + 5;  // enough columns to span the tile plus margin
  const lonMin = nw.lon - 2 * py;
  // Row r center = nw.lat - r*py; column k center = lonMin + (k+0.5)*py.
  return { n, py, cols, lonMin, lonW: nw.lon, lonE: se.lon,
           bbox: [lonMin, se.lat - py / 2, lonMin + cols * py, nw.lat + py / 2] };
}

/** raw: Float32Array(cols*n) from the server. Returns Float32Array(n*n) on the world grid (n defaults to N). */
export function resample(raw, plan) {
  const { n, py, cols, lonMin, lonW, lonE } = plan, out = new Float32Array(n * n), step = (lonE - lonW) / (n - 1);
  for (let c = 0; c < n; c++) {
    const s = (lonW + c * step - lonMin) / py - 0.5, c0 = Math.floor(s), f = s - c0;
    for (let r = 0; r < n; r++) {
      const a = raw[r * cols + c0], b = raw[r * cols + c0 + 1];
      out[r * n + c] = a + (b - a) * f;
    }
  }
  return out;
}

// ---- Despiking -------------------------------------------------------------------------------------------
// Removes needles (and pits) narrower than 3 samples that stick out more than T meters: grey-scale opening/closing
// with a 3x3 window. Cliffs, steep slopes and ridges wider than 2 samples are unchanged.
export const spikeStats = { removed: 0 };

function morph(src, n, dst, sign) { // 3x3 max (sign +1) or min (sign -1), edges clamped
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    let v = src[r * n + c];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = Math.min(n - 1, Math.max(0, r + dr)), cc = Math.min(n - 1, Math.max(0, c + dc)), w = src[rr * n + cc];
      if (sign > 0 ? w > v : w < v) v = w;
    }
    dst[r * n + c] = v;
  }
}
export function despike(h, n, T) {
  const t1 = new Float32Array(n * n), open = new Float32Array(n * n), close = new Float32Array(n * n);
  morph(h, n, t1, -1); morph(t1, n, open, +1);    // opening = erode, then dilate
  morph(h, n, t1, +1); morph(t1, n, close, -1);   // closing = dilate, then erode
  let cnt = 0;
  for (let k = 0; k < h.length; k++) {
    if (h[k] - open[k] > T) { h[k] = open[k]; cnt++; }
    else if (close[k] - h[k] > T) { h[k] = close[k]; cnt++; }
  }
  spikeStats.removed += cnt;
  return cnt;
}

// ---- Web Mercator requests (native projection of the USGS aerial imagery server; much faster than asking it to reproject) ----
const R_EARTH = 6378137, mercX = lon => lon * Math.PI / 180 * R_EARTH, mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R_EARTH;

/** Plan a Web Mercator request for a world area: square pixels in map units, ground pixel = size/(n-1) meters. */
export function planAreaMercator(x0, z0, size, n) {
  const nw = worldToLatLon(x0, z0), se = worldToLatLon(x0 + size, z0 + size), cell = size / (n - 1);
  const pm = cell / Math.cos((nw.lat + se.lat) / 2 * Math.PI / 180), m = 3 * pm;           // map meters per pixel, 3 px margin
  const xmin = mercX(nw.lon) - m, ymax = mercY(nw.lat) + m;
  const cols = Math.ceil((mercX(se.lon) + m - xmin) / pm), rows = Math.ceil((ymax - (mercY(se.lat) - m)) / pm);
  return { n, x0, z0, cell, pm, cols, rows, xmin, ymax, bbox: [xmin, ymax - rows * pm, xmin + cols * pm, ymax] };
}
/** raw: Float32Array(cols*rows) from the server -> Float32Array(n*n) on the world grid (bilinear). */
export function resampleMercator(raw, plan) {
  const { n, x0, z0, cell, pm, cols, rows, xmin, ymax } = plan, out = new Float32Array(n * n), X = new Float64Array(n), Y = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    X[k] = (mercX(worldToLatLon(x0 + k * cell, z0).lon) - xmin) / pm - 0.5;
    Y[k] = (ymax - mercY(worldToLatLon(x0, z0 + k * cell).lat)) / pm - 0.5;
  }
  for (let r = 0; r < n; r++) {
    const yy = Math.floor(Y[r]), fy = Y[r] - yy, y1 = Math.min(rows - 1, yy + 1), y0i = Math.max(0, yy);
    for (let c = 0; c < n; c++) {
      const xx = Math.floor(X[c]), fx = X[c] - xx, x1 = Math.min(cols - 1, xx + 1), x0i = Math.max(0, xx);
      out[r * n + c] = (raw[y0i * cols + x0i] * (1 - fx) + raw[y0i * cols + x1] * fx) * (1 - fy) + (raw[y1 * cols + x0i] * (1 - fx) + raw[y1 * cols + x1] * fx) * fy;
    }
  }
  return out;
}
