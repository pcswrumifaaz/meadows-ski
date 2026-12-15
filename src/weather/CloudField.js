// Builds the 3D weather field the shader raymarches: per voxel, liquid water content (cloud/fog) and precipitation intensity.
// Channels (uint8): R = LWC * 100 (g/m3, max 2.55), G = precipitation * 30 (mm/h liquid, max 8.5; rain is scaled down so snow reads denser).
// Everything comes from the weather state: storm layers from the regime, fog from humidity (dew point vs temperature, so it forms on cold nights),
// terrain lift from the wind and the ground slope. Built in slices so the game never stalls.
import { CONFIG } from '../core/config.js';
import { Z_REF } from './WeatherSim.js';
import { clamp } from './psychro.js';

export const GRID = { nx: 96, ny: 48, nz: 96, sx: 24000, sy: 4800, sz: 24000, y0: -1200 };   // world meters; y0 = bottom (elevation = y + origin.elevM)
const ELEV0 = CONFIG.origin.elevM, smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash2 = (i, j, s) => { let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(s | 0, 2147483629); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
export function noise2(x, z, s = 0) { const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  return (hash2(i, j, s) * (1 - u) + hash2(i + 1, j, s) * u) * (1 - v) + (hash2(i, j + 1, s) * (1 - u) + hash2(i + 1, j + 1, s) * u) * v; }
const fbm2 = (x, z, s) => 0.55 * noise2(x, z, s) + 0.3 * noise2(x * 2.1, z * 2.1, s + 7) + 0.15 * noise2(x * 4.3, z * 4.3, s + 13);

// Build a stack of distinct, fairly thin cloud decks inside the regime's broad cloud envelope.
// Each deck is 150-300 m (about 500-1,000 ft) thick. Gaps stay clear; peak liquid-water
// content is kept comparable to the old solid deck rather than fading the clouds out.
function makeCloudBands(base, top) {
  const span = Math.max(0, top - base);
  if (span < 150) return [{ base, top }];
  let seed = (Math.floor(base * 17) ^ Math.floor(top * 31) ^ 0x5f3759df) >>> 0;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const bands = [];
  let z = base + 30 + rand() * 90;
  while (z < top - 120 && bands.length < 16) {
    const thickness = 150 + rand() * 150;
    const bandTop = Math.min(top, z + thickness);
    if (bandTop - z >= 120) bands.push({ base: z, top: bandTop });
    z = bandTop + 90 + rand() * 160;
  }
  // Keep at least one substantial deck if the available envelope is unusually shallow.
  if (!bands.length) bands.push({ base, top });
  return bands;
}

/** Periodic 3D value noise. The integer lattice wraps exactly at each octave,
 * so the 64^3 texture has no seams on any axis when sampled with RepeatWrapping. */
const fade5 = t => t * t * t * (t * (t * 6 - 15) + 10);
const mod = (v, n) => ((v % n) + n) % n;
function hash3(i, j, k, seed) {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 2246822519) ^ Math.imul(seed | 0, 3266489917);
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function periodicNoise3(x, y, z, period, seed) {
  const X = x * period, Y = y * period, Z = z * period;
  const ix = Math.floor(X), iy = Math.floor(Y), iz = Math.floor(Z);
  const fx = fade5(X - ix), fy = fade5(Y - iy), fz = fade5(Z - iz);
  const a = mod(ix, period), b = mod(iy, period), c = mod(iz, period);
  const h = (dx, dy, dz) => hash3(mod(a + dx, period), mod(b + dy, period), mod(c + dz, period), seed);
  const mix = (u, v, t) => u + (v - u) * t;
  const z00 = mix(h(0, 0, 0), h(0, 0, 1), fz);
  const z10 = mix(h(1, 0, 0), h(1, 0, 1), fz);
  const z01 = mix(h(0, 1, 0), h(0, 1, 1), fz);
  const z11 = mix(h(1, 1, 0), h(1, 1, 1), fz);
  return mix(mix(z00, z10, fx), mix(z01, z11, fx), fy);
}

/** Detailed, tileable 3D FBM. Octaves have independent seeds and increasing vertical detail. */
export function makeNoise3D(n = 64) {
  const out = new Uint8Array(n * n * n);
  const octaves = [
    { frequency: 4, amplitude: 0.50, seed: 11 },
    { frequency: 8, amplitude: 0.27, seed: 23 },
    { frequency: 16, amplitude: 0.15, seed: 37 },
    { frequency: 32, amplitude: 0.08, seed: 53 }
  ];
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const px = x / n, py = y / n, pz = z / n;
    let value = 0;
    for (const octave of octaves) {
      value += octave.amplitude * periodicNoise3(px, py, pz, octave.frequency, octave.seed);
    }
    out[x + n * (y + n * z)] = Math.round(clamp(value, 0, 1) * 255);
  }
  return out;
}

export class FieldBuilder {
  constructor() { const n = GRID.nx * GRID.ny * GRID.nz * 2; this.back = new Uint8Array(n); this.front = new Uint8Array(n); this.job = null; this.boxMin = [0, GRID.y0, 0]; this.version = 0; }

  /** Start building a field centred (horizontally) on cx, cz for a weather state. ground(x,z) -> world height or undefined. driftX/Z shift the cloud pattern with the wind. */
  begin({ cx, cz, state, ground, driftX = 0, driftZ = 0 }) {
    const { nx, ny, nz, sx, sz, sy, y0 } = GRID, dx = sx / nx, dz = sz / nz, dy = sy / ny, bx = Math.round((cx - sx / 2) / 1000) * 1000, bz = Math.round((cz - sz / 2) / 1000) * 1000, pf = state.profile;
    const h = new Float32Array(nx * nz); for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) h[i + nx * k] = ground(bx + (i + 0.5) * dx, bz + (k + 0.5) * dz) ?? 0;
    let hs = h; for (let p = 0; p < 3; p++) { const o = new Float32Array(h.length); for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { let s = 0, c = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const ii = i + a, kk = k + b; if (ii >= 0 && ii < nx && kk >= 0 && kk < nz) { s += hs[ii + nx * kk]; c++; } } o[i + nx * k] = s / c; } hs = o; }
    const wnd = pf.wind(1800), vx = wnd.u, vz = -wnd.v;                      // wind in world axes (x east, z south)
    const layers = []; for (let j = 0; j < ny; j++) { const z = y0 + (j + 0.5) * dy + ELEV0; layers.push({ z, fog: pf.fog(z), snow: pf.Tw(z) <= 0.3 }); }
    const cloudBands = makeCloudBands(state.zBase, state.zTop);
    this.job = { bx, bz, dx, dz, dy, nx, ny, nz, h, hs, vx, vz, layers, cloudBands, state, driftX, driftZ, col: 0, seed: state.seed || 0 };
  }

  /** Work for up to maxMs. Returns true when the field is finished (then front/boxMin/version are updated). */
  step(maxMs = 4) {
    const J = this.job; if (!J) return true; const t0 = performance.now(), { nx, ny, nz, dx, dz, hs, vx, vz, layers, cloudBands, state } = J, d = this.back, cover = state.cover, S = state.S;
    const zB = state.zBase, zT = state.zTop, cloudy = cover > 0.02;
    while (J.col < nx * nz) {
      const i = J.col % nx, k = (J.col / nx) | 0, x = J.bx + (i + 0.5) * dx, z = J.bz + (k + 0.5) * dz;
      const gx = ((hs[Math.min(nx - 1, i + 1) + nx * k] - hs[Math.max(0, i - 1) + nx * k]) / (dx * (i === 0 || i === nx - 1 ? 1 : 2))), gz = ((hs[i + nx * Math.min(nz - 1, k + 1)] - hs[i + nx * Math.max(0, k - 1)]) / (dz * (k === 0 || k === nz - 1 ? 1 : 2)));
      const w = vx * gx + vz * gz, lift = clamp(w * 700, -500, 900);              // terrain-forced ascent (m/s) and the cloud lift it implies (m)
      // Localized cloud cells: a tighter, coherent horizontal field creates a few substantial
      // cloud masses instead of filling the whole map with noisy fragments. Storms widen them
      // slightly, but never turn the entire field into one continuous blanket.
      const px = (x + J.driftX) * 0.00020, pz = (z + J.driftZ) * 0.00020;
      const n2 = 0.88 * noise2(px, pz, 3) + 0.12 * noise2(px * 1.55, pz * 1.55, 10);
      const nF = fbm2(px * 1.25 + 11, pz * 1.25 - 5, 9);
      const m = smooth(0.62 - 0.08 * cover, 0.78 - 0.08 * cover, n2), base = zB - 0.7 * lift, top = zT + 0.35 * lift, depth = Math.max(1, top - base);
      const fogMask = smooth(0.52, 0.74, nF), Scol = cloudy && m > 0.5 && S > 0 ? S * clamp(1 + 0.45 * w, 0.15, 2.6) * (cover < 0.98 ? smooth(0.5, 0.8, n2) : 1) : 0;
      for (let j = 0; j < ny; j++) {
        const L = layers[j], idx = (i + nx * (j + ny * k)) * 2; let lwc = 0;
        if (cloudy && m > 0) {
          // Thin stacked decks with soft edges and full interior density; empty gaps remain genuinely clear.
          for (const band of cloudBands) {
            const thickness = band.top - band.base;
            if (L.z > band.base && L.z < band.top) {
              const shape = smooth(band.base, band.base + thickness * 0.2, L.z)
                          * smooth(band.top, band.top - thickness * 0.2, L.z);
              lwc = Math.max(lwc, 0.62 * shape * m);
            }
          }
        }
        if (L.fog > 0) lwc = Math.max(lwc, Math.min(0.7, L.fog) * fogMask);
        d[idx] = Math.round(clamp(lwc * 100, 0, 255)); d[idx + 1] = Scol > 0 && L.z < top ? Math.round(clamp(Scol * (L.snow ? 1 : 0.45) * 30, 0, 255)) : 0;
      }
      J.col++; if ((J.col & 15) === 0 && performance.now() - t0 > maxMs) return false;
    }
    const tmp = this.front; this.front = this.back; this.back = tmp; this.boxMin = [J.bx, GRID.y0, J.bz]; this.version++; this.job = null; return true;
  }
}
