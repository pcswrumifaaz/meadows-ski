// Simulated December weather for Mt. Hood Meadows (no real data). A seeded chain of Pacific-Northwest regimes (frontal storms, post-frontal
// showers, overcast, high-pressure ridges with valley inversions, cold east-wind events) drives temperature, DEW POINT, pressure, wind and precip.
// Humidity is physical: dew point is the conserved quantity, temperature cycles with the sun, so RH, fog and cloud base follow from both.
// Time is simulation seconds since Dec 1 00:00 local; the caller advances it (100x real time).
import { es, relHumidity, wetBulb, stationPressure, fogLWC, snowToLiquid, clamp } from './psychro.js';

export const Z_REF = 1640, Z_FLOOR = 500;             // reference altitude (Meadows base) and valley floor, m ASL
export const START_T = 9 * 86400 + 8 * 3600;          // Dec 10, 08:00
const lerp = (a, b, t) => a + (b - a) * t, smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash1 = (i, s) => { let h = Math.imul(i | 0, 374761393) ^ Math.imul(s | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
export function noise1(x, s = 0) { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hash1(i, s) * (1 - u) + hash1(i + 1, s) * u; }

// Each regime: ranges [lo, hi] are sampled per event. Dref = dew-point depression at Z_REF in clear air (K); zBase/zTop = cloud layer (m ASL);
// vm = extra dew point (K) trapped in a valley cold pool; cover = cloud fraction; Speak = peak precipitation (mm/h liquid); wind = speed at Z_REF (m/s); dir = direction wind blows FROM (deg); inv = night inversion strength (K).
const R = {
  frontal:  { dur: [10, 28], Tmean: [-6.5, 0.8], amp: 1.2, lapse: -5.0, Dref: [0.1, 1.0], zBase: [450, 1000], zTop: [2600, 4200], cover: [0.78, 0.96], Speak: [0.5, 2.6], wind: [9, 20], dir: [205, 255], pmsl: [992, 1006], inv: 0, vm: 0 },
  showers:  { dur: [6, 18], Tmean: [-9, -2.5], amp: 2.2, lapse: -6.5, Dref: [2.5, 7], zBase: [1100, 1900], zTop: [2600, 3900], cover: [0.36, 0.72], Speak: [0.35, 1.2], wind: [7, 16], dir: [265, 320], pmsl: [1003, 1014], inv: 0, vm: 0 },
  overcast: { dur: [6, 24], Tmean: [-7, 0], amp: 1.5, lapse: -5.5, Dref: [0.8, 5.5], zBase: [2200, 2500], zTop: [2900, 3700], cover: [0.68, 0.94], Speak: [0, 0.15], wind: [2, 9], dir: [180, 300], pmsl: [1013, 1024], inv: [1, 3], vm: [1, 2] },
  ridge:    { dur: [10, 40], Tmean: [-6, 1.0], amp: 4.5, lapse: -5.0, Dref: [6, 12], zBase: 1500, zTop: 1600, cover: 0, Speak: 0, wind: [1, 6], dir: [0, 360], pmsl: [1022, 1036], inv: [4, 9], vm: [2, 5] },
  east:     { dur: [12, 48], Tmean: [-12, -3], amp: 3, lapse: -6.0, Dref: [11, 18], zBase: 1500, zTop: 1600, cover: 0, Speak: 0, wind: [8, 18], dir: [60, 110], pmsl: [1018, 1030], inv: [0, 1], vm: 0 },
};
const NEXT = { ridge: [['frontal', .45], ['overcast', .2], ['east', .2], ['ridge', .15]], frontal: [['showers', .55], ['overcast', .2], ['ridge', .25]], showers: [['ridge', .4], ['frontal', .35], ['overcast', .2], ['showers', .05]],
  overcast: [['frontal', .45], ['ridge', .25], ['showers', .2], ['east', .1]], east: [['frontal', .35], ['ridge', .3], ['overcast', .35]] };

export class WeatherSim {
  constructor(seed = 1, startRegime = 'overcast') { this.seed = seed; this.r = rng(seed * 7919 + 13); this.events = []; this.startRegime = startRegime; }
  _pick(range) { return Array.isArray(range) ? lerp(range[0], range[1], this.r()) : range; }
  _make(name, start) {
    const d = R[name], r = this.r, p = {};
    for (const k of ['Tmean', 'amp', 'lapse', 'Dref', 'zBase', 'zTop', 'cover', 'Speak', 'wind', 'dir', 'pmsl', 'inv', 'vm']) p[k] = this._pick(d[k]);
    const dur = this._pick(d.dur) * 3600; p.zInv = 1000 + 500 * r();
    return { name, start, end: start + dur, tr: Math.min(3 * 3600, dur * 0.35), p, seed: Math.floor(r() * 1e6) };
  }
  _ensure(t) {
    if (!this.events.length) this.events.push(this._make(this.startRegime, 0));
    while (this.events[this.events.length - 1].end < t + 40 * 3600) {
      const last = this.events[this.events.length - 1]; let x = this.r(), nm = NEXT[last.name][0][0];
      for (const [n, pr] of NEXT[last.name]) { if (x < pr) { nm = n; break; } x -= pr; }
      this.events.push(this._make(nm, last.end));
    }
  }
  _precip(e, t) { // mm/h liquid water equivalent at Z_REF for one event
    const p = e.p, u = clamp((t - e.start) / (e.end - e.start), 0, 1);
    if (e.name === 'frontal') return p.Speak * Math.pow(Math.sin(Math.PI * u), 1.2) * (0.7 + 0.6 * noise1(t / 2700, e.seed));
    if (e.name === 'showers') return p.Speak * Math.pow(Math.max(0, (noise1(t / 4500, e.seed) - 0.4) / 0.6), 1.3);
    if (e.name === 'overcast') return p.Speak * Math.max(0, (noise1(t / 9000, e.seed) - 0.55) / 0.45);
    return 0;
  }

  state(t) {
    this._ensure(t);
    let i = this.events.findIndex(e => t < e.end); if (i < 0) i = this.events.length - 1;
    const a = this.events[i], b = this.events[Math.min(i + 1, this.events.length - 1)], w = t > a.end - a.tr ? smooth((t - (a.end - a.tr)) / a.tr) : 0, p = {};
    for (const k of Object.keys(a.p)) p[k] = k === 'dir' ? lerp(a.p[k], ((b.p[k] - a.p[k] + 540) % 360) - 180 + a.p[k], w) : lerp(a.p[k], b.p[k], w);
    const hod = ((t / 3600) % 24 + 24) % 24, diurnal = Math.cos(2 * Math.PI * (hod - 14.5) / 24);
    const T = p.Tmean + p.amp * diurnal + 2 * (noise1(t / 14400, 11 + this.seed) - 0.5);
    const nightF = clamp((Math.cos(2 * Math.PI * (hod - 3) / 24) + 0.3) / 1.3, 0, 1);            // 1 at ~3-6 am, 0 in the afternoon
    const dTinv = p.inv * (0.15 + 0.85 * nightF), S = Math.max(0, lerp(this._precip(a, t), this._precip(b, t), w));
    const wspd = Math.max(0.3, p.wind * (0.78 + 0.44 * noise1(t / 1500, 5 + this.seed))), dir = ((p.dir % 360) + 360) % 360;
    // Moisture changes on multiple time scales instead of staying almost fixed for an entire regime.
    // Positive anomalies lower dew-point depression (higher RH); short pulses ride on slower moist/dry periods.
    const moistureSwing = (noise1(t / 2600, 91 + this.seed) - 0.5) * 3.6
                        + (noise1(t / 720, 103 + this.seed) - 0.5) * 1.5;
    const Dref = clamp(p.Dref - moistureSwing, 0.05, 22);
    const st = { t, hod, regime: w < 0.5 ? a.name : b.name, blend: w, T, Dref, lapse: p.lapse, zInv: p.zInv, dTinv, vm: p.vm, zBase: p.zBase, zTop: p.zTop, cover: clamp(p.cover, 0, 1), pmsl: p.pmsl + 0.8 * (noise1(t / 20000, 3) - 0.5), windSpeed: wspd, windDir: dir, S };
    const pf = this.profile(st); st.profile = pf;
    st.Td = pf.Td(Z_REF); st.RH = pf.RH(Z_REF); st.Tw = wetBulb(T, st.RH); st.pStn = stationPressure(st.pmsl, Z_REF);
    st.phase = S < 0.02 ? 'none' : st.Tw <= 0.3 ? 'snow' : st.Tw <= 1.5 ? 'mixed' : 'rain';
    st.snowCmH = st.phase === 'snow' ? S * snowToLiquid(T) / 10 : st.phase === 'mixed' ? S * 6 / 10 : 0;
    st.snowLevel = pf.snowLevel(); st.freezeLevel = pf.freezeLevel(); st.fogTop = pf.fogTop();
    return st;
  }

  /** Vertical structure for one state: T(z), Td(z), RH(z), wind(z) ..., z in m ASL. */
  profile(st) {
    const { T: Tref, lapse, zInv, dTinv, zBase, zTop, cover } = st, Tdref = Tref - st.Dref;
    const Tfree = z => Tref + lapse * (z - Z_REF) / 1000, Ttop = Tfree(zInv);
    const T = z => (dTinv > 0.01 && z < zInv) ? Ttop - dTinv * (zInv - Math.max(z, Z_FLOOR)) / (zInv - Z_FLOOR) : Tfree(z);
    const pool = z => (dTinv > 0.01 && z < zInv) ? st.vm * (zInv - Math.max(z, Z_FLOOR)) / (zInv - Z_FLOOR) : 0;      // cold-pool air keeps its moisture
    // Layered moisture filaments vary dew point with height and drift slowly over time.
    const moistureLayer = z => (noise1((z + st.t * 0.035) / 520, 211 + this.seed) - 0.5) * 2.6
                             + (noise1((z - st.t * 0.012) / 185, 223 + this.seed) - 0.5) * 0.9;
    const Tdu = z => (z <= Z_REF ? Tdref + 1.8 * (Z_REF - z) / 1000 : Tdref - 4 * (z - Z_REF) / 1000) + pool(z) + moistureLayer(z);
    const clearD = z => Math.max(0, T(z) - Tdu(z));                                                          // cooling below Tdu makes fog: the cap
    const layerD = z => z < zBase ? 0.2 + 3.5 * (zBase - z) / 1000 : z <= zTop ? 0 : 3 + 8 * (z - zTop) / 1000;
    const D = z => cover < 0.02 ? clearD(z) : (1 - cover) * clearD(z) + cover * layerD(z);
    const Td = z => T(z) - D(z), RH = z => clamp(es(Td(z)) / es(T(z)), 0, 1);
    const Tw = z => wetBulb(T(z), Math.min(RH(z), 0.995));
    const wind = z => { const k = Math.pow(clamp(z, 300, 6000) / Z_REF, 0.22), dirD = st.windDir + 12 * (z - Z_REF) / 1000, a = dirD * Math.PI / 180; return { speed: st.windSpeed * k, dir: dirD, u: -st.windSpeed * k * Math.sin(a), v: -st.windSpeed * k * Math.cos(a) }; }; // u east, v north
    const scan = f => { let z = 6000; while (z > 300 && f(z - 25)) z -= 25; return z > 300 ? z : 300; };
    const fog = z => z > 2500 ? 0 : fogLWC(T(z), Tdu(z)) * (1 - cover);                  // boundary-layer fog only (storm clouds come from the cloud layer)
    return { T, Td, RH, Tw, Tdu, wind, fog, clearD,
      snowLevel: () => scan(z => Tw(z) <= 0.3), freezeLevel: () => scan(z => T(z) <= 0),
      fogTop: () => { let top = 0; for (let z = Z_FLOOR; z < 2000; z += 25) if (fog(z) > 0.02) top = z; return top; } };
  }
}

/** Sun direction (world: x east, y up, z south) and elevation (deg) at sim time t, at 45.33 N. */
export function sunAt(t) {
  const doy = 335 + t / 86400, hod = ((t / 3600) % 24 + 24) % 24, lat = 45.33 * Math.PI / 180, dec = -23.44 * Math.PI / 180 * Math.cos(2 * Math.PI * (doy + 10) / 365);
  const H = (hod - 12) * 15 * Math.PI / 180, sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H), el = Math.asin(clamp(sinEl, -1, 1));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat)) + Math.PI;     // from north, clockwise
  return { elev: el * 180 / Math.PI, dir: [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)] };
}
