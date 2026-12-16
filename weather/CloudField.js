// Builds the 3D weather field the shader raymarches: per voxel, liquid water content (cloud/fog) and precipitation intensity.
// Channels (uint8): R = LWC * 100 (g/m3, max 2.55), G = precipitation * 30 (mm/h liquid, max 8.5; rain is scaled down so snow reads denser).
// Everything comes from the weather state: storm layers from the regime, fog from humidity (dew point vs temperature, so it forms on cold nights),
// terrain lift from the wind and the ground slope. Built in slices so the game never stalls.
import { CONFIG } from '../core/config.js';
import { Z_REF } from './WeatherSim.js';
import { clamp } from './psychro.js';

export const GRID = { nx: 96, ny: 96, nz: 96, sx: 24000, sy: 9600, sz: 24000, y0: -1200 };   // world meters; y0 = bottom (elevation = y + origin.elevM)
const ELEV0 = CONFIG.origin.elevM, smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash2 = (i, j, s) => { let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(s | 0, 2147483629); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
export function noise2(x, z, s = 0) { const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  return (hash2(i, j, s) * (1 - u) + hash2(i + 1, j, s) * u) * (1 - v) + (hash2(i, j + 1, s) * (1 - u) + hash2(i + 1, j + 1, s) * u) * v; }
const fbm2 = (x, z, s) => 0.55 * noise2(x, z, s) + 0.3 * noise2(x * 2.1, z * 2.1, s + 7) + 0.15 * noise2(x * 4.3, z * 4.3, s + 13);

/** Periodic 3D value noise. The integer lattice wraps exactly at each octave,
 * so the 64^3 texture has no seams on any axis when sampled with RepeatWrapping. */
const fade5 = t => t * t * t * (t * (t * 6 - 15) + 10);
const fade3 = t => t * t * (3 - 2 * t);
function valueNoise3(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = fade3(x - ix), fy = fade3(y - iy), fz = fade3(z - iz);
  const h = (dx, dy, dz) => hash3(ix + dx, iy + dy, iz + dz, seed);
  const mix = (a, b, t) => a + (b - a) * t;
  const z0 = mix(mix(h(0, 0, 0), h(1, 0, 0), fx), mix(h(0, 1, 0), h(1, 1, 0), fx), fy);
  const z1 = mix(mix(h(0, 0, 1), h(1, 0, 1), fx), mix(h(0, 1, 1), h(1, 1, 1), fx), fy);
  return mix(z0, z1, fz);
}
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
    this.job = { bx, bz, dx, dz, dy, nx, ny, nz, h, hs, vx, vz, layers, state, driftX, driftZ, col: 0, seed: state.seed || 0 };
  }

  /** Work for up to maxMs. Returns true when the field is finished (then front/boxMin/version are updated). */
  step(maxMs = 4) {
    const J = this.job; if (!J) return true; const t0 = performance.now(), { nx, ny, nz, dx, dz, hs, vx, vz, layers, state } = J, d = this.back, cover = state.cover, S = state.S;
    const zB = state.zBase, zT = state.zTop, cloudy = cover > 0.02;
    while (J.col < nx * nz) {
      const i = J.col % nx, k = (J.col / nx) | 0, x = J.bx + (i + 0.5) * dx, z = J.bz + (k + 0.5) * dz;
      const gx = ((hs[Math.min(nx - 1, i + 1) + nx * k] - hs[Math.max(0, i - 1) + nx * k]) / (dx * (i === 0 || i === nx - 1 ? 1 : 2))), gz = ((hs[i + nx * Math.min(nz - 1, k + 1)] - hs[i + nx * Math.max(0, k - 1)]) / (dz * (k === 0 || k === nz - 1 ? 1 : 2)));
      const w = vx * gx + vz * gz, lift = clamp(w * 700, -500, 900);              // terrain-forced ascent (m/s) and the cloud lift it implies (m)
      // Separate cloud masses, with broad coverage cells and smaller irregular edges.
      // This gives fronts a recognizable footprint instead of one unbroken map-wide sheet.
      const cloudX = x + J.driftX, cloudZ = z + J.driftZ;
      const px = cloudX * 0.00022, pz = cloudZ * 0.00022;
      const patchNoise = 0.62 * noise2(px, pz, J.seed + 3)
                       + 0.38 * noise2(px * 2.15 + 7, pz * 2.15 - 4, J.seed + 10);
      const edgeNoise = fbm2(px * 1.35 + 11, pz * 1.35 - 5, J.seed + 19);
      const cloudMask = smooth(0.44 + (1 - cover) * 0.16, 0.69 + (1 - cover) * 0.12, patchNoise);
      const base = zB - 0.7 * lift;
      const depth = Math.max(900, zT - base);
      const baseShape = 0.7 * noise2(cloudX * 0.00016, cloudZ * 0.00016, J.seed + 81)
                      + 0.3 * noise2(cloudX * 0.00039, cloudZ * 0.00039, J.seed + 82);
      const topShape = 0.62 * noise2(cloudX * 0.00022, cloudZ * 0.00022, J.seed + 93)
                     + 0.38 * noise2(cloudX * 0.00053, cloudZ * 0.00053, J.seed + 94);

      // Seeded overlapping puff cells create individual rising cloud turrets. The broad
      // coverage mask joins nearby puffs into one cloud mass while leaving scalloped edges.
      const cellSize = 4600, cellI = Math.floor(cloudX / cellSize), cellK = Math.floor(cloudZ / cellSize);
      let lobeStrength = 0, lobeRadius = 3, lobeHeight = 0.5;
      const cellChance = 0.34 + cover * 0.66;
      for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) {
        const gi = cellI + cx, gk = cellK + cz;
        const present = hash3(gi, 17, gk, J.seed + 131);
        if (present > cellChance) continue;
        const centerX = (gi + 0.20 + hash3(gi, 0, gk, J.seed + 101) * 0.60) * cellSize;
        const centerZ = (gk + 0.20 + hash3(gi, 1, gk, J.seed + 103) * 0.60) * cellSize;
        const radiusX = cellSize * (0.48 + hash3(gi, 2, gk, J.seed + 105) * 0.10);
        const radiusZ = cellSize * (0.48 + hash3(gi, 3, gk, J.seed + 107) * 0.10);
        const radial = Math.sqrt(((cloudX - centerX) / radiusX) ** 2 + ((cloudZ - centerZ) / radiusZ) ** 2);
        const influence = smooth(1.30, 0.48, radial);
        if (influence > lobeStrength) {
          lobeStrength = influence;
          lobeRadius = radial;
          lobeHeight = 0.72 + 0.56 * hash3(gi, 4, gk, J.seed + 109);
        }
      }
      // Flatter shared bases; each cell can rise into a taller rounded turret.
      const cloudBase = base + (baseShape - 0.5) * 110;
      const cloudTop = Math.min(6100, base + depth * (0.46 + 0.61 * lobeStrength * lobeHeight) + (topShape - 0.5) * 240);
      const fogMask = smooth(0.52, 0.74, edgeNoise);
      const m = cloudMask;
      const Scol = cloudy && m > 0.5 && S > 0 ? S * clamp(1 + 0.45 * w, 0.15, 2.6) * (cover < 0.98 ? smooth(0.5, 0.8, patchNoise) : 1) : 0;
      // Fade density near the finite field boundary instead of exposing a hard volume wall.
      const edgeDistance = Math.min(x - J.bx, J.bx + GRID.sx - x, z - J.bz, J.bz + GRID.sz - z);
      const volumeFade = smooth(0, 2800, edgeDistance);
      const warpX = (noise2(cloudX * 0.00031, cloudZ * 0.00031, J.seed + 31) - 0.5) * 1250;
      const warpZ = (noise2(cloudX * 0.00031 + 13, cloudZ * 0.00031 - 9, J.seed + 32) - 0.5) * 1250;
      const sx = cloudX + warpX, sz = cloudZ + warpZ;
      const windLen = Math.max(1, Math.hypot(vx, vz));
      const along = cloudX * (vx / windLen) + cloudZ * (vz / windLen);
      const across = -cloudX * (vz / windLen) + cloudZ * (vx / windLen);
      // Cirrus and small fair-weather cumulus are independent 3D populations, so they
      // remain present even when the main synoptic cloud cover is zero.
      const cirrusBase = 7250 + (valueNoise3(cloudX / 9000, 0, cloudZ / 9000, J.seed + 401) - 0.5) * 500;
      const cirrusTop = 9850 + (valueNoise3(cloudX / 7600, 0, cloudZ / 7600, J.seed + 409) - 0.5) * 220;
      for (let j = 0; j < ny; j++) {
        const L = layers[j], idx = (i + nx * (j + ny * k)) * 2; let lwc = 0;
        if (cloudy && cloudMask > 0) {
          // Two 3D scales create connected cauliflower lobes. Smaller vertical scales than
          // horizontal scales produce rising towers and scalloped tops, not pancake layers.
          const yWorld = L.z;
          const broad = valueNoise3(sx / 3300, yWorld / 1450, sz / 3300, J.seed + 7);
          const medium = valueNoise3(sx / 1550, yWorld / 690, sz / 1550, J.seed + 17);
          const fine = valueNoise3(sx / 720, yWorld / 330, sz / 720, J.seed + 29);
          const structure = 0.52 * broad + 0.31 * medium + 0.17 * fine;
          const occupancy = smooth(0.405, 0.655, structure);
          const lowerEdge = smooth(cloudBase, cloudBase + 180, yWorld);
          const upperEdge = smooth(cloudTop, cloudTop - 520, yWorld);
          const height01 = clamp((yWorld - cloudBase) / Math.max(1, cloudTop - cloudBase), 0, 1);
          // Puffs are broad at the base and taper gently as they rise; fine 3D turbulence
          // rounds the edges without turning the cloud into noisy static.
          const taper = 1 - 0.24 * height01;
          const puff = smooth(1.28, 0.58, lobeRadius / taper);
          const puffProfile = 0.42 + 0.58 * puff;
          const convectiveProfile = 0.80 + 0.36 * smooth(0.12, 0.92, height01);
          lwc = 1.08 * occupancy * cloudMask * puffProfile * lowerEdge * upperEdge * convectiveProfile * volumeFade;
        }

        const yWorld = L.z;
        // Persistent small cumulus: detached rounded cells roughly 0.5-1.2 km across.
        // These are sampled in XYZ, not drawn as cards or screen-facing sprites.
        if (yWorld > 4950 && yWorld < 6500) {
          const tinyBroad = valueNoise3(along / 1550, yWorld / 560, across / 1550, J.seed + 301);
          const tinyFine = valueNoise3(along / 780, yWorld / 310, across / 780, J.seed + 307);
          const tinyShape = 0.72 * tinyBroad + 0.28 * tinyFine;
          const tinyOccupancy = smooth(0.735, 0.835, tinyShape);
          const tinyBase = smooth(5050, 5250, yWorld);
          const tinyTop = smooth(6350, 6050, yWorld);
          const tinyLwc = 0.115 * tinyOccupancy * tinyBase * tinyTop * volumeFade;
          lwc = Math.max(lwc, tinyLwc);
        }

        // High-altitude cirrus: sparse, elongated filaments with nonzero depth in all
        // three axes. Wind-relative coordinates stretch the wisps without flattening them.
        if (yWorld > 7000 && yWorld < 10020) {
          const cirrusBroad = valueNoise3(along / 8200, yWorld / 1550, across / 3400, J.seed + 421);
          const cirrusFine = valueNoise3(along / 3900, yWorld / 720, across / 1500, J.seed + 433);
          const fibers = 1 - Math.abs(2 * cirrusFine - 1);
          const veil = smooth(0.43, 0.70, cirrusBroad);
          const strands = smooth(0.70, 0.91, fibers);
          const lower = smooth(cirrusBase, cirrusBase + 420, yWorld);
          const upper = smooth(cirrusTop, cirrusTop - 520, yWorld);
          const cirrusLwc = 0.018 * veil * strands * lower * upper * volumeFade;
          lwc = Math.max(lwc, cirrusLwc);
        }

        if (L.fog > 0) lwc = Math.max(lwc, Math.min(0.7, L.fog) * fogMask);
        d[idx] = Math.round(clamp(lwc * 100, 0, 255)); d[idx + 1] = Scol > 0 && L.z < top ? Math.round(clamp(Scol * (L.snow ? 1 : 0.45) * 30, 0, 255)) : 0;
      }
      J.col++; if ((J.col & 15) === 0 && performance.now() - t0 > maxMs) return false;
    }
    const tmp = this.front; this.front = this.back; this.back = tmp; this.boxMin = [J.bx, GRID.y0, J.bz]; this.version++; this.job = null; return true;
  }
}
