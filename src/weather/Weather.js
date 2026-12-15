// Ties the simulated weather to the game: time (100x), the 3D weather field, sun / sky / fog, snowfall particles, and an info panel.
import * as THREE from 'three';
import { WeatherSim, START_T, sunAt } from './WeatherSim.js';
import { FieldBuilder, GRID, makeNoise3D } from './CloudField.js';
import { VolumetricPass } from './VolumetricPass.js';
import { Precipitation } from './Precipitation.js';
import { CONFIG } from '../core/config.js';
import { clamp } from './psychro.js';

const ELEV0 = CONFIG.origin.elevM, lerp = (a, b, t) => a + (b - a) * t, smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const LABEL = { frontal: 'Storm front', showers: 'Snow showers', overcast: 'Overcast', ridge: 'High pressure, clear', east: 'Cold east wind' };
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const SPEEDS = [1, 10, 100, 1000];

export class Weather {
  constructor({ scene, renderer, camera, terrain, sun, hemi, seed = (Math.random() * 1e6) | 0, timeScale = 100, driftScale = 10, panel = true }) {
    Object.assign(this, { scene, renderer, camera, terrain, sun, hemi, timeScale, driftScale }); this.seed = seed;
    this.volumetric = true; this.sim = new WeatherSim(seed, 'overcast'); this.simT = START_T; this.real = 0; this.lastState = -1; this.state = this.sim.state(this.simT);
    this.builder = new FieldBuilder(); this.D = { x: 0, z: 0 }; this.buildD = { x: 0, z: 0 }; this.shownD = { x: 0, z: 0 }; this.buildStart = -1e9; this.local = null;
    const { nx, ny, nz } = GRID;
    this.fieldTex = new THREE.Data3DTexture(new Uint8Array(nx * ny * nz * 2), nx, ny, nz);
    Object.assign(this.fieldTex, { format: THREE.RGFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, wrapR: THREE.ClampToEdgeWrapping, unpackAlignment: 1, needsUpdate: true });
    this.noiseTex = new THREE.Data3DTexture(makeNoise3D(64), 64, 64, 64);
    Object.assign(this.noiseTex, { format: THREE.RedFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, wrapR: THREE.RepeatWrapping, unpackAlignment: 1, needsUpdate: true });
    this.pass = new VolumetricPass(renderer, scene, camera, this.fieldTex, this.noiseTex);
    // Share the exact cloud-field and sun-direction uniforms with the terrain shader,
    // so its cloud shadows follow the same moving weather volume as the volumetric sky.
    this.terrain?.setCloudLighting(this.pass.uniforms);
    this.precip = new Precipitation(scene);
    this._refreshLocal(); this._beginBuild(); while (!this.builder.step(1e9)) { /* first field is built at once */ } this._publish();
    if (typeof document !== 'undefined') {
      if (panel) {
        this.panel = document.createElement('div'); Object.assign(this.panel.style, { position: 'fixed', top: '10px', right: '12px', color: '#fff', font: '12px/1.45 ui-monospace, Menlo, monospace', textShadow: '0 1px 3px #000a', whiteSpace: 'pre', pointerEvents: 'none', textAlign: 'right' }); document.body.appendChild(this.panel);
      }
      // Keep the weather hotkeys active even when the compact custom HUD replaces the old text panel.
      addEventListener('keydown', e => { if (e.key === 'v') this.volumetric = !this.volumetric; if (e.key === 'q') { const Q = [0.75, 0.9, 1]; this.pass.scale = Q[(Q.indexOf(this.pass.scale) + 1) % 3]; this.pass.resize(); } if (e.key === 't') this.timeScale = SPEEDS[(SPEEDS.indexOf(this.timeScale) + 1) % SPEEDS.length]; if (e.key === 'n') { this.simT += 6 * 3600; this.lastState = -1; } });
    }
    this._lights(); this._text();
  }

  resize() { this.pass.resize(); }
  _beginBuild() {
    this.builder.begin({ cx: this.camera.position.x, cz: this.camera.position.z, state: this.state, ground: (x, z) => this.terrain.getHeight(x, z), driftX: -this.D.x, driftZ: -this.D.z });
    this.buildD = { x: this.D.x, z: this.D.z }; this.buildStart = this.real;
  }
  _publish() { this.fieldTex.image.data.set(this.builder.front); this.fieldTex.needsUpdate = true; this.shownD = { ...this.buildD }; this.pass.uniforms.uBoxMin.value.set(...this.builder.boxMin); }

  /** Conditions at the camera: temperature, humidity, wind from the profile; precipitation read from the 3D field itself so visuals and numbers agree. */
  _refreshLocal() {
    const st = this.state, pf = st.profile, zc = this.camera.position.y + ELEV0, w = pf.wind(zc);
    const { nx, ny, nz, sx, sy, sz, y0 } = GRID, b = this.builder.boxMin, sh = { x: this.D.x - this.shownD.x, z: this.D.z - this.shownD.z };
    const i = Math.floor((this.camera.position.x - sh.x - b[0]) / (sx / nx)), j = Math.floor((this.camera.position.y - y0) / (sy / ny)), k = Math.floor((this.camera.position.z - sh.z - b[2]) / (sz / nz));
    let lwc = 0, S = 0; if (i >= 0 && i < nx && j >= 0 && j < ny && k >= 0 && k < nz) { const idx = (i + nx * (j + ny * k)) * 2; lwc = this.builder.front[idx] / 100; S = this.builder.front[idx + 1] / 30; }
    const Tw = pf.Tw(zc), snow = Tw <= 0.3; this.local = { z: zc, T: pf.T(zc), Td: pf.Td(zc), RH: pf.RH(zc), Tw, wind: w, lwc, S: snow ? S : S / 0.45, snow, visibility: 3.9 / Math.max(1e-6, (0.1875 * lwc / 6) + (S > 0 ? 0.0035 * Math.pow(S, 0.9) : 0)) };
  }

  update(dt) {
    dt = Math.min(dt, 0.1); this.real += dt; this.simT += dt * this.timeScale;
    if (this.real - this.lastState > 0.25) { this.state = this.sim.state(this.simT); this.lastState = this.real; this._refreshLocal(); this._lights(); this._text(); }
    const w = this.state.profile.wind(1800); this.D.x += w.u * this.driftScale * dt; this.D.z += -w.v * this.driftScale * dt;
    if (!this.builder.job && this.real - this.buildStart > 2) this._beginBuild();
    if (this.builder.job && this.builder.step(1.5)) this._publish();
    const u = this.pass.uniforms; u.uShift.value.set(this.D.x - this.shownD.x, 0, this.D.z - this.shownD.z); u.uWind.value.set(-this.D.x * 0.0042, 0, -this.D.z * 0.0042); u.uTime.value = this.real;
    const L = this.local, dens = L.S > 0.02 ? clamp(Math.sqrt(L.S / (L.snow ? 2.5 : 4)), 0.05, 1) : 0, surf = L.wind;
    this.precip.update(this.camera.position, dens, L.snow, [surf.u * 0.5, -surf.v * 0.5], this.real);
  }

  /** Volumetric weather pass; press V to fall back to the plain renderer if anything looks wrong. */
  render() { if (this.volumetric) this.pass.render(); else this.renderer.render(this.scene, this.camera); }

  _lights() {
    const st = this.state, sun = sunAt(this.simT), day = smooth(-4, 10, sun.elev), cover = st.cover * (st.zBase < 3000 ? 1 : 0.5);
    const warm = 1 - smooth(2, 22, sun.elev), u = this.pass.uniforms, gray = new THREE.Vector3(0.50, 0.53, 0.58).multiplyScalar(0.25 + 0.75 * day);
    const zen = new THREE.Vector3(lerp(0.01, 0.12, day), lerp(0.015, 0.28, day), lerp(0.04, 0.65, day)).lerp(gray.clone().multiplyScalar(0.8), cover * 0.8);
    const hor = new THREE.Vector3(lerp(0.03, 0.55, day) + 0.35 * warm * day, lerp(0.04, 0.68, day) + 0.08 * warm * day, lerp(0.07, 0.84, day) - 0.15 * warm * day).lerp(gray, cover * 0.85);
    u.uSkyZenith.value.copy(zen); u.uSkyHorizon.value.copy(hor); u.uAmbient.value.copy(hor).multiplyScalar(0.55 + 0.1 * day); u.uSunDir.value.set(...sun.dir);
    u.uSunColor.value.set(lerp(1, 1.0, 1 - warm), lerp(0.55, 0.93, 1 - warm), lerp(0.3, 0.82, 1 - warm)).multiplyScalar(1.3 * smooth(-1, 8, sun.elev) * (1 - 0.55 * cover));
    // Use the same weather radiance as the cloud shader, mapped onto Three.js scene lights.
    // Keep directional and sky illumination on the standard material; no cloud-shadow sampling.
    const sunRgb = u.uSunColor.value, sunPeak = Math.max(sunRgb.x, sunRgb.y, sunRgb.z, 1e-5);
    if (this.sun) {
      this.sun.position.set(...sun.dir.map(v => v * 1000));
      this.sun.color.setRGB(sunRgb.x / sunPeak, sunRgb.y / sunPeak, sunRgb.z / sunPeak, THREE.LinearSRGBColorSpace);
      this.sun.intensity = sunPeak * 1.4;
    }
    const skyPeak = Math.max(zen.x, zen.y, zen.z, 1e-5), groundPeak = Math.max(hor.x, hor.y, hor.z, 1e-5);
    const ambientPeak = Math.max(u.uAmbient.value.x, u.uAmbient.value.y, u.uAmbient.value.z);
    if (this.hemi) {
      this.hemi.color.setRGB(zen.x / skyPeak, zen.y / skyPeak, zen.z / skyPeak, THREE.LinearSRGBColorSpace);
      this.hemi.groundColor.setRGB(hor.x / groundPeak, hor.y / groundPeak, hor.z / groundPeak, THREE.LinearSRGBColorSpace);
      this.hemi.intensity = Math.max(0.28, ambientPeak * 2.2);
    }
    if (this.scene.fog) { this.scene.fog.color.setRGB(hor.x, hor.y, hor.z); this.scene.fog.near = 3000; this.scene.fog.far = lerp(26000, 6000, clamp((this.local.RH - 0.75) / 0.25, 0, 1) * 0.7 + clamp(this.local.S / 3, 0, 1) * 0.3); }
    if (this.scene.background && this.scene.background.isColor) this.scene.background.setRGB(hor.x, hor.y, hor.z);
    this.sunInfo = sun;
  }

  _text() {
    const st = this.state, L = this.local, F = c => (c * 9 / 5 + 32).toFixed(0), day = Math.floor(this.simT / 86400) + 1, hh = Math.floor(st.hod), mm = Math.floor((st.hod % 1) * 60), w = L.wind;
    const dir = COMPASS[Math.round(((w.dir % 360) + 360) % 360 / 22.5) % 16], precip = st.phase === 'none' ? 'none' : st.phase === 'snow' ? `snow ${st.snowCmH.toFixed(1)} cm/h (${st.S.toFixed(1)} mm/h water)` : `${st.phase} ${st.S.toFixed(1)} mm/h`;
    this.text = [`Dec ${day}  ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}   x${this.timeScale} (T speed, N +6 h, V volumetric ${this.volumetric ? 'on' : 'off'}, Q quality ${this.pass.scale})`, LABEL[st.regime] + (st.blend > 0.05 && st.blend < 0.95 ? ' (changing)' : ''),
      `Base ${st.T.toFixed(1)}C / ${F(st.T)}F   dew point ${st.Td.toFixed(1)}C   humidity ${(st.RH * 100).toFixed(0)}%`, `Pressure ${st.pStn.toFixed(0)} hPa (sea level ${st.pmsl.toFixed(0)})   wet-bulb ${st.Tw.toFixed(1)}C`,
      `Wind ${dir} ${w.speed.toFixed(0)} m/s (${(w.speed * 2.237).toFixed(0)} mph) aloft`, `Precip: ${precip}`, `Freezing level ${Math.round(st.freezeLevel)} m   snow level ${Math.round(st.snowLevel)} m` + (st.cover > 0.3 ? `   cloud ${Math.round(st.zBase)}-${Math.round(st.zTop)} m` : '') + (st.fogTop > 0 ? `   valley fog to ${st.fogTop} m` : ''),
      `Here (${Math.round(L.z)} m): ${L.T.toFixed(1)}C, humidity ${(L.RH * 100).toFixed(0)}%, ` + (L.lwc > 0.02 ? `in cloud, visibility ${Math.round(L.visibility)} m` : 'clear air') + (L.S > 0.02 ? `, ${L.snow ? 'snowing' : 'raining'} ${L.S.toFixed(1)} mm/h` : '')].join('\n');
    if (this.panel) this.panel.textContent = this.text;
  }
  stats() { const st = this.state; return `${LABEL[st.regime]} ${st.T.toFixed(0)}C RH ${(st.RH * 100).toFixed(0)}%`; }
}
