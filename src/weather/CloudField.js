// Builds the 3D weather field the shader raymarches.
// Channels (uint8):
// R = liquid water content * 100 (g/m3)
// G = precipitation * 30 (mm/h liquid)
//
// Features:
// - 3D fractal cloud noise
// - Vertical cloud turbulence
// - Large-scale cloud structures
// - Small-scale density variation
// - Wind-driven cloud movement
// - Terrain-forced cloud lifting
// - Humidity-driven fog
// - Temperature-dependent precipitation
// - Incremental field generation

import { CONFIG } from '../core/config.js';
import { Z_REF } from './WeatherSim.js';
import { clamp } from './psychro.js';

export const GRID = {
  nx: 96,
  ny: 48,
  nz: 96,
  sx: 24000,
  sy: 4800,
  sz: 24000,
  y0: -1200
};

const ELEV0 = CONFIG.origin.elevM;

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------
// 2D VALUE NOISE
// ------------------------------------------------------------

const hash2 = (i, j, s) => {
  let h =
    Math.imul(i | 0, 374761393) ^
    Math.imul(j | 0, 668265263) ^
    Math.imul(s | 0, 2147483629);

  h = Math.imul(h ^ (h >>> 13), 1274126177);

  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export function noise2(x, z, s = 0) {
  const i = Math.floor(x);
  const j = Math.floor(z);

  const fx = x - i;
  const fz = z - j;

  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);

  return (
    (hash2(i, j, s) * (1 - u) +
      hash2(i + 1, j, s) * u) *
      (1 - v) +
    (hash2(i, j + 1, s) * (1 - u) +
      hash2(i + 1, j + 1, s) * u) *
      v
  );
}

const fbm2 = (x, z, s) =>
  0.55 * noise2(x, z, s) +
  0.30 * noise2(x * 2.1, z * 2.1, s + 7) +
  0.15 * noise2(x * 4.3, z * 4.3, s + 13);

// ------------------------------------------------------------
// 3D VALUE NOISE
// ------------------------------------------------------------

const hash3 = (x, y, z, seed) => {
  let h =
    Math.imul(x | 0, 374761393) ^
    Math.imul(y | 0, 668265263) ^
    Math.imul(z | 0, 2147483647) ^
    Math.imul(seed | 0, 1274126177);

  h = Math.imul(h ^ (h >>> 13), 1274126177);

  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

function noise3(x, y, z, frequency, seed) {
  const X = x * frequency;
  const Y = y * frequency;
  const Z = z * frequency;

  const ix = Math.floor(X);
  const iy = Math.floor(Y);
  const iz = Math.floor(Z);

  const fx = X - ix;
  const fy = Y - iy;
  const fz = Z - iz;

  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = fz * fz * (3 - 2 * fz);

  const h = (a, b, c) =>
    hash3(
      ix + a,
      iy + b,
      iz + c,
      seed
    );

  const x00 = h(0, 0, 0) * (1 - u) + h(1, 0, 0) * u;
  const x10 = h(0, 1, 0) * (1 - u) + h(1, 1, 0) * u;
  const x01 = h(0, 0, 1) * (1 - u) + h(1, 0, 1) * u;
  const x11 = h(0, 1, 1) * (1 - u) + h(1, 1, 1) * u;

  const y0 = x00 * (1 - v) + x10 * v;
  const y1 = x01 * (1 - v) + x11 * v;

  return y0 * (1 - w) + y1 * w;
}

function fbm3(x, y, z, seed = 0) {
  return (
    noise3(x, y, z, 2, seed) * 0.48 +
    noise3(x, y, z, 4, seed + 1) * 0.27 +
    noise3(x, y, z, 8, seed + 2) * 0.16 +
    noise3(x, y, z, 16, seed + 3) * 0.09
  );
}

/**
 * Generates a tileable 3D noise volume.
 * Intended for GPU texture use in the cloud shader.
 */
export function makeNoise3D(n = 64) {
  const out = new Uint8Array(n * n * n);

  const hash = (x, y, z, f, seed) =>
    hash3(
      ((x % f) + f) % f,
      ((y % f) + f) % f,
      ((z % f) + f) % f,
      seed
    );

  const octave = (x, y, z, f, seed) => {
    const X = x * f;
    const Y = y * f;
    const Z = z * f;

    const i = Math.floor(X);
    const j = Math.floor(Y);
    const k = Math.floor(Z);

    const fx = X - i;
    const fy = Y - j;
    const fz = Z - k;

    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const w = fz * fz * (3 - 2 * fz);

    const h = (a, b, c) =>
      hash(i + a, j + b, k + c, f, seed);

    const x00 = h(0, 0, 0) * (1 - u) + h(1, 0, 0) * u;
    const x10 = h(0, 1, 0) * (1 - u) + h(1, 1, 0) * u;
    const x01 = h(0, 0, 1) * (1 - u) + h(1, 0, 1) * u;
    const x11 = h(0, 1, 1) * (1 - u) + h(1, 1, 1) * u;

    return (
      (x00 * (1 - v) + x10 * v) * (1 - w) +
      (x01 * (1 - v) + x11 * v) * w
    );
  };

  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const px = x / n;
        const py = y / n;
        const pz = z / n;

        const value =
          octave(px, py, pz, 4, 1) * 0.50 +
          octave(px, py, pz, 8, 2) * 0.27 +
          octave(px, py, pz, 16, 3) * 0.15 +
          octave(px, py, pz, 32, 4) * 0.08;

        out[x + n * (y + n * z)] =
          Math.round(clamp(value, 0, 1) * 255);
      }
    }
  }

  return out;
}

// ------------------------------------------------------------
// CLOUD FIELD BUILDER
// ------------------------------------------------------------

export class FieldBuilder {
  constructor() {
    const n = GRID.nx * GRID.ny * GRID.nz * 2;

    this.back = new Uint8Array(n);
    this.front = new Uint8Array(n);

    this.job = null;
    this.boxMin = [0, GRID.y0, 0];
    this.version = 0;
  }

  /**
   * Start building a weather field.
   *
   * ground(x,z) -> world height
   * driftX/Z -> wind-driven cloud displacement
   */
  begin({
    cx,
    cz,
    state,
    ground,
    driftX = 0,
    driftZ = 0
  }) {
    const {
      nx, ny, nz,
      sx, sz, sy, y0
    } = GRID;

    const dx = sx / nx;
    const dz = sz / nz;
    const dy = sy / ny;

    const bx = Math.round((cx - sx / 2) / 1000) * 1000;
    const bz = Math.round((cz - sz / 2) / 1000) * 1000;

    const pf = state.profile;

    // Terrain height sampling.
    const h = new Float32Array(nx * nz);

    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        h[i + nx * k] =
          ground(
            bx + (i + 0.5) * dx,
            bz + (k + 0.5) * dz
          ) ?? 0;
      }
    }

    // Smooth terrain for stable lift calculations.
    let hs = h;

    for (let p = 0; p < 3; p++) {
      const o = new Float32Array(h.length);

      for (let k = 0; k < nz; k++) {
        for (let i = 0; i < nx; i++) {
          let s = 0;
          let c = 0;

          for (let a = -1; a <= 1; a++) {
            for (let b = -1; b <= 1; b++) {
              const ii = i + a;
              const kk = k + b;

              if (
                ii >= 0 && ii < nx &&
                kk >= 0 && kk < nz
              ) {
                s += hs[ii + nx * kk];
                c++;
              }
            }
          }

          o[i + nx * k] = s / c;
        }
      }

      hs = o;
    }

    // Wind.
    const wnd = pf.wind(1800);

    const vx = wnd.u;
    const vz = -wnd.v;

    // Atmospheric layers.
    const layers = [];

    for (let j = 0; j < ny; j++) {
      const elevation =
        y0 + (j + 0.5) * dy + ELEV0;

      layers.push({
        z: elevation,
        fog: pf.fog(elevation),
        snow: pf.Tw(elevation) <= 0.3
      });
    }

    this.job = {
      bx, bz,
      dx, dz, dy,
      nx, ny, nz,
      h, hs,
      vx, vz,
      layers,
      state,
      driftX,
      driftZ,
      col: 0,
      seed: state.seed || 0
    };
  }

  /**
   * Incrementally build the weather field.
   * Returns true when finished.
   */
  step(maxMs = 4) {
    const J = this.job;

    if (!J) return true;

    const t0 = performance.now();

    const {
      nx, ny, nz,
      dx, dz,
      hs, vx, vz,
      layers, state,
      seed
    } = J;

    const d = this.back;

    const cover = state.cover;
    const S = state.S;

    const zB = state.zBase;
    const zT = state.zTop;

    const cloudy = cover > 0.02;

    while (J.col < nx * nz) {
      const i = J.col % nx;
      const k = (J.col / nx) | 0;

      const x = J.bx + (i + 0.5) * dx;
      const z = J.bz + (k + 0.5) * dz;

      // ------------------------------------------------------
      // TERRAIN LIFT
      // ------------------------------------------------------

      const gx =
        (
          hs[Math.min(nx - 1, i + 1) + nx * k] -
          hs[Math.max(0, i - 1) + nx * k]
        ) /
        (dx * (i === 0 || i === nx - 1 ? 1 : 2));

      const gz =
        (
          hs[i + nx * Math.min(nz - 1, k + 1)] -
          hs[i + nx * Math.max(0, k - 1)]
        ) /
        (dz * (k === 0 || k === nz - 1 ? 1 : 2));

      const w = vx * gx + vz * gz;

      const lift = clamp(w * 700, -500, 900);

      // ------------------------------------------------------
      // HORIZONTAL CLOUD STRUCTURE
      // ------------------------------------------------------

      const px = (x + J.driftX) * 0.00016;
      const pz = (z + J.driftZ) * 0.00016;

      const n2 = fbm2(px, pz, 3);

      const nF = fbm2(
        px * 1.7 + 11,
        pz * 1.7 - 5,
        9
      );

      const m = cover >= 0.98
        ? 1
        : smooth(1 - cover - 0.12, 1 - cover + 0.12, n2);

      // ------------------------------------------------------
      // CLOUD BASE AND TOP
      // ------------------------------------------------------

      const base =
        zB -
        0.7 * lift +
        400 * (
          fbm2(px * 1.3 + 3, pz * 1.3 - 7, 21) - 0.5
        );

      const top =
        zT +
        0.35 * lift +
        600 * (
          fbm2(px * 1.3 - 9, pz * 1.3 + 4, 22) - 0.5
        );

      const depth = Math.max(1, top - base);

      const fogMask = smooth(0.12, 0.5, nF);

      // ------------------------------------------------------
      // PRECIPITATION
      // ------------------------------------------------------

      const Scol =
        cloudy && m > 0.5 && S > 0
          ? S *
            clamp(1 + 0.45 * w, 0.15, 2.6) *
            (cover < 0.98 ? smooth(0.5, 0.8, n2) : 1)
          : 0;

      // ------------------------------------------------------
      // VOLUMETRIC CLOUD FIELD
      // ------------------------------------------------------
      // Evaluate the 3D field at every height, including just outside
      // the old 2D base/top. This lets 3D noise actually reshape the
      // cloud boundary instead of only decorating its interior.

      for (let j = 0; j < ny; j++) {
        const L = layers[j];

        const idx =
          (i + nx * (j + ny * k)) * 2;

        let lwc = 0;

        if (cloudy) {
          // Coordinates are tied to world-space altitude, not normalized
          // cloud height. This prevents the noise from stretching when
          // cloud depth changes and gives the sides real 3D structure.
          const nx3 = px * 0.85;
          const ny3 = (L.z - zB) * 0.00035;
          const nz3 = pz * 0.85;

          // Low-frequency 3D domain warp. Each axis is displaced
          // independently so the cloud boundary folds and billows in
          // X, Y and Z instead of forming vertically extruded columns.
          const warpX = noise3(
            nx3 + 4.1, ny3 + 1.7, nz3 - 2.3,
            2, seed + 61
          ) - 0.5;

          const warpY = noise3(
            nx3 - 3.2, ny3 + 5.4, nz3 + 1.1,
            2, seed + 62
          ) - 0.5;

          const warpZ = noise3(
            nx3 + 7.3, ny3 - 2.6, nz3 - 6.2,
            2, seed + 63
          ) - 0.5;

          const wx = nx3 + warpX * 0.75;
          const wy = ny3 + warpY * 0.48;
          const wz = nz3 + warpZ * 0.75;

          // Large billowing masses.
          const large = fbm3(
            wx, wy, wz,
            seed + 10
          );

          // Medium-scale cauliflower-like lobes.
          const medium = fbm3(
            wx * 2.2 + 7,
            wy * 1.8 - 2,
            wz * 2.2 - 4,
            seed + 30
          );

          // Fine erosion. Kept weaker because the field has 100 m
          // vertical voxels and cannot represent arbitrarily tiny detail.
          const fine = fbm3(
            wx * 3.4 - 12,
            wy * 2.6 + 3,
            wz * 3.4 + 9,
            seed + 50
          );

          // A separate 3D signal changes the cloud edge with altitude.
          const edgeNoise = noise3(
            wx * 1.35,
            wy * 1.6,
            wz * 1.35,
            3,
            seed + 70
          );

          const densityNoise =
            large * 0.50 +
            medium * 0.30 +
            fine * 0.12 +
            edgeNoise * 0.08;

          // Independently deform the lower and upper boundaries in 3D.
          // These are real displaced boundaries, not just density detail
          // painted inside the original 2D envelope.
          const baseDisplacement =
            (large - 0.5) * 260 +
            (medium - 0.5) * 120;

          const topDisplacement =
            (edgeNoise - 0.5) * 300 +
            (fine - 0.5) * 110;

          const deformedBase = base - baseDisplacement;
          const deformedTop = top + topDisplacement;
          const deformedDepth = Math.max(1, deformedTop - deformedBase);

          const distanceToBoundary = Math.min(
            L.z - deformedBase,
            deformedTop - L.z
          );

          const boundaryMask = smooth(
            -60,
            120,
            distanceToBoundary
          );

          // Turn the old horizontal coverage mask into a 3D mask.
          // The 3D term breaks up the vertical wall at cloud edges.
          const coverageField =
            m + (large - 0.5) * 0.52 + (medium - 0.5) * 0.16;

          const coverageMask = cover >= 0.98
            ? 1
            : smooth(0.16, 0.66, coverageField);

          // Normalized height is used only for the broad atmospheric
          // profile; it no longer determines the 3D noise coordinates.
          const height01 = clamp(
            (L.z - deformedBase) / deformedDepth,
            0,
            1
          );

          const verticalProfile =
            smooth(0.0, 0.10, height01) *
            smooth(1.0, 0.68, height01);

          // Remove the artificial minimum density that previously filled
          // every point inside the envelope. This allows real gaps and
          // rounded, separated billows to form in the volume.
          const density = smooth(
            0.30,
            0.57,
            densityNoise
          ) * 1.35;

          const baseDensity = Math.min(
            1.1,
            0.4 * 0.0022 * Math.max(0, L.z - deformedBase)
          );

          lwc =
            baseDensity *
            verticalProfile *
            boundaryMask *
            coverageMask *
            density;

          lwc = clamp(lwc, 0, 1.1);
        }

        // ----------------------------------------------------
        // FOG
        // ----------------------------------------------------

        if (L.fog > 0) {
          lwc = Math.max(
            lwc,
            Math.min(0.7, L.fog) * fogMask
          );
        }

        // ----------------------------------------------------
        // WRITE WEATHER VOXEL
        // ----------------------------------------------------

        d[idx] = Math.round(
          clamp(lwc * 100, 0, 255)
        );

        d[idx + 1] =
          Scol > 0 && L.z < top
            ? Math.round(
                clamp(
                  Scol * (L.snow ? 1 : 0.45) * 30,
                  0,
                  255
                )
              )
            : 0;
      }

      J.col++;

      // Avoid blocking the game thread.
      if (
        (J.col & 15) === 0 &&
        performance.now() - t0 > maxMs
      ) {
        return false;
      }
    }

    // --------------------------------------------------------
    // SWAP BUFFERS
    // --------------------------------------------------------

    const tmp = this.front;

    this.front = this.back;
    this.back = tmp;

    this.boxMin = [
      J.bx,
      GRID.y0,
      J.bz
    ];

    this.version++;

    this.job = null;

    return true;
  }
}
