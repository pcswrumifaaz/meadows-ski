
// Builds the 3D weather field the shader raymarches: per voxel, liquid water content (cloud/fog) and precipitation intensity.
// Channels (uint8): R = LWC * 100 (g/m3, max 2.55), G = precipitation * 30 (mm/h liquid, max 8.5; rain is scaled down so snow reads denser).
// Everything comes from the weather state: storm layers from the regime, fog from humidity (dew point vs temperature, so it forms on cold nights),
// terrain lift from the wind and the ground slope. Built in slices so the game never stalls.
import { CONFIG } from '../core/config.js';
import { Z_REF } from './WeatherSim.js';
import { clamp } from './psychro.js';

export const GRID = { nx: 96, ny: 48, nz: 96, sx: 24000, sy: 4800, sz: 24000, y0: -1200 };
const ELEV0 = CONFIG.origin.elevM;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const hash2 = (i, j, s) => {
  let h = Math.imul(i | 0, 374761393)
    ^ Math.imul(j | 0, 668265263)
    ^ Math.imul(s | 0, 2147483629);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export function noise2(x, z, s = 0) {
  const i = Math.floor(x), j = Math.floor(z);
  const fx = x - i, fz = z - j;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);

  return (
    (hash2(i, j, s) * (1 - u) + hash2(i + 1, j, s) * u) * (1 - v)
    + (hash2(i, j + 1, s) * (1 - u) + hash2(i + 1, j + 1, s) * u) * v
  );
}

const fbm2 = (x, z, s) =>
  0.42 * noise2(x, z, s) +
  0.27 * noise2(x * 2.0, z * 2.0, s + 7) +
  0.17 * noise2(x * 4.0, z * 4.0, s + 13) +
  0.09 * noise2(x * 8.0, z * 8.0, s + 19) +
  0.05 * noise2(x * 16.0, z * 16.0, s + 25);

/** Tileable 3D value-noise fbm (uint8, size^3) for cloud detail in the shader. */
export function makeNoise3D(n = 64) {
  const out = new Uint8Array(n * n * n);
  const lat = (f, i, j, k, s) => {
    return hash2(
      ((i % f) + f) % f + ((k % f) + f) % f * 131,
      ((j % f) + f) % f,
      s + f
    );
  };

  const oct = (x, y, z, f, s) => {
    const X = x * f, Y = y * f, Z = z * f;
    const i = Math.floor(X), j = Math.floor(Y), k = Math.floor(Z);
    const fx = X - i, fy = Y - j, fz = Z - k;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const w = fz * fz * (3 - 2 * fz);

    const L = (a, b, c) => lat(f, i + a, j + b, k + c, s);
    const l = (a, b) => L(a, b, 0) * (1 - w) + L(a, b, 1) * w;

    return (
      (l(0, 0) * (1 - u) + l(1, 0) * u) * (1 - v)
      + (l(0, 1) * (1 - u) + l(1, 1) * u) * v
    );
  };

  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const px = x / n, py = y / n, pz = z / n;
        const v =
          0.5 * oct(px, py, pz, 4, 1) +
          0.28 * oct(px, py, pz, 8, 2) +
          0.14 * oct(px, py, pz, 16, 3) +
          0.08 * oct(px, py, pz, 32, 4);

        out[x + n * (y + n * z)] = Math.round(clamp(v, 0, 1) * 255);
      }
    }
  }

  return out;
}

export class FieldBuilder {
  constructor() {
    const n = GRID.nx * GRID.ny * GRID.nz * 2;
    this.back = new Uint8Array(n);
    this.front = new Uint8Array(n);
    this.job = null;
    this.boxMin = [0, GRID.y0, 0];
    this.version = 0;
  }

  /** Start building a field centred (horizontally) on cx, cz for a weather state. ground(x,z) -> world height or undefined. driftX/Z shift the cloud pattern with the wind. */
  begin({ cx, cz, state, ground, driftX = 0, driftZ = 0 }) {
    const { nx, ny, nz, sx, sz, sy, y0 } = GRID;
    const dx = sx / nx, dz = sz / nz, dy = sy / ny;
    const bx = Math.round((cx - sx / 2) / 1000) * 1000;
    const bz = Math.round((cz - sz / 2) / 1000) * 1000;
    const pf = state.profile;

    const h = new Float32Array(nx * nz);
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        h[i + nx * k] = ground(
          bx + (i + 0.5) * dx,
          bz + (k + 0.5) * dz
        ) ?? 0;
      }
    }

    let hs = h;
    for (let p = 0; p < 3; p++) {
      const o = new Float32Array(h.length);
      for (let k = 0; k < nz; k++) {
        for (let i = 0; i < nx; i++) {
          let s = 0, c = 0;
          for (let a = -1; a <= 1; a++) {
            for (let b = -1; b <= 1; b++) {
              const ii = i + a, kk = k + b;
              if (ii >= 0 && ii < nx && kk >= 0 && kk < nz) {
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

    const wnd = pf.wind(1800);
    const vx = wnd.u, vz = -wnd.v;

    const layers = [];
    for (let j = 0; j < ny; j++) {
      const z = y0 + (j + 0.5) * dy + ELEV0;
      layers.push({
        z,
        fog: pf.fog(z),
        snow: pf.Tw(z) <= 0.3
      });
    }

    this.job = {
      bx, bz, dx, dz, dy, nx, ny, nz, h, hs,
      vx, vz, layers, state, driftX, driftZ,
      col: 0,
      seed: state.seed || 0
    };
  }

  /** Work for up to maxMs. Returns true when the field is finished (then front/boxMin/version are updated). */
  step(maxMs = 4) {
    const J = this.job;
    if (!J) return true;

    const t0 = performance.now();
    const {
      nx, ny, nz, dx, dz, hs, vx, vz, layers, state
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

      const gx =
        (hs[Math.min(nx - 1, i + 1) + nx * k]
        - hs[Math.max(0, i - 1) + nx * k])
        / (dx * (i === 0 || i === nx - 1 ? 1 : 2));

      const gz =
        (hs[i + nx * Math.min(nz - 1, k + 1)]
        - hs[i + nx * Math.max(0, k - 1)])
        / (dz * (k === 0 || k === nz - 1 ? 1 : 2));

      const w = vx * gx + vz * gz;
      const lift = clamp(w * 700, -500, 900);

      const px = (x + J.driftX) * 0.00016;
      const pz = (z + J.driftZ) * 0.00016;
      const n2 = fbm2(px, pz, 3);

      const base = zB - 0.7 * lift;
      const top = zT + 0.35 * lift;
      const depth = Math.max(1, top - base);

      const mColumn = smooth(
        1 - cover - 0.12,
        1 - cover + 0.12,
        n2
      );

      const Scol = cloudy && mColumn > 0.5 && S > 0
        ? S * clamp(1 + 0.45 * w, 0.15, 2.6)
          * (cover < 0.98 ? smooth(0.5, 0.8, n2) : 1)
        : 0;

      for (let j = 0; j < ny; j++) {
        const L = layers[j];
        const idx = (i + nx * (j + ny * k)) * 2;
        let lwc = 0;

        const layerT = clamp((L.z - base) / depth, 0, 1);

        // Keep cloud formations aligned across altitude layers.
        const verticalNoise = fbm2(
          px * 1.15 + 17.3,
          pz * 1.15 - 9.7,
          21
        );
        const verticalBlend = smooth(0, 1, layerT);
        const cloudShape = n2 * 0.75
          + verticalNoise * 0.25 * verticalBlend;

        const m = smooth(
          1 - cover + 0.12,
          1 - cover + 0.40,
          cloudShape
        );

        if (cloudy && m > 0 && L.z > base && L.z < top) {
          lwc = Math.min(1.1, 0.4 * 0.0005 * (L.z - base))
            * smooth(top, top - 0.25 * depth, L.z)
            * m;
        }

        // Reduced fog density: keeps humidity-driven fog, but makes it less opaque.
        if (L.fog > 0) {
          const fogMask = smooth(0.05, 0.65, L.fog);
          const fogLwc = Math.min(0.35, L.fog * 0.5) * fogMask;
          lwc = Math.max(lwc, fogLwc);
        }

        d[idx] = Math.round(clamp(lwc * 100, 0, 255));
        d[idx + 1] = Scol > 0 && L.z < top
          ? Math.round(clamp(Scol * (L.snow ? 1 : 0.45) * 30, 0, 255))
          : 0;
      }

      J.col++;
      if ((J.col & 15) === 0 && performance.now() - t0 > maxMs) {
        return false;
      }
    }

    const tmp = this.front;
    this.front = this.back;
    this.back = tmp;
    this.boxMin = [J.bx, GRID.y0, J.bz];
    this.version++;
    this.job = null;
    return true;
  }
}
