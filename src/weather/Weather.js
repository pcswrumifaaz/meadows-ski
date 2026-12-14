
import * as THREE from 'three';
import { WeatherSim, START_T, sunAt } from './WeatherSim.js';
import { FieldBuilder, GRID, makeNoise3D } from './CloudField.js';
import { VolumetricPass } from './VolumetricPass.js';
import { Precipitation } from './Precipitation.js';
import { CONFIG } from '../core/config.js';
import { clamp } from './psychro.js';

const ELEV0 = CONFIG.origin.elevM;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const LABEL = {
  frontal: 'Storm front',
  showers: 'Snow showers',
  overcast: 'Overcast',
  ridge: 'High pressure, clear',
  east: 'Cold east wind'
};

const COMPASS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'
];

const SPEEDS = [1, 10, 100, 1000];

export class Weather {
  constructor({
    scene,
    renderer,
    camera,
    terrain,
    sun,
    hemi,
    seed = (Math.random() * 1e6) | 0,
    timeScale = 100,
    driftScale = 10,
    panel = true
  }) {
    Object.assign(this, {
      scene, renderer, camera, terrain,
      sun, hemi, timeScale, driftScale
    });

    this.seed = seed;
    this.volumetric = true;
    this.sim = new WeatherSim(seed, 'overcast');
    this.simT = START_T;
    this.real = 0;
    this.lastState = -1;
    this.state = this.sim.state(this.simT);

    this.builder = new FieldBuilder();

    this.D = { x: 0, z: 0 };
    this.buildD = { x: 0, z: 0 };
    this.shownD = { x: 0, z: 0 };
    this.buildStart = -1e9;
    this.local = null;

    const { nx, ny, nz } = GRID;

    this.fieldTex = new THREE.Data3DTexture(
      new Uint8Array(nx * ny * nz * 2),
      nx, ny, nz
    );

    Object.assign(this.fieldTex, {
      format: THREE.RGFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      wrapR: THREE.ClampToEdgeWrapping,
      unpackAlignment: 1,
      needsUpdate: true
    });

    this.noiseTex = new THREE.Data3DTexture(
      makeNoise3D(64), 64, 64, 64
    );

    Object.assign(this.noiseTex, {
      format: THREE.RedFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      wrapR: THREE.RepeatWrapping,
      unpackAlignment: 1,
      needsUpdate: true
    });

    this.pass = new VolumetricPass(
      renderer, scene, camera,
      this.fieldTex, this.noiseTex
    );

    this.precip = new Precipitation(scene);

    this._refreshLocal();
    this._beginBuild();

    while (!this.builder.step(1e9)) {
      // Build initial weather field.
    }

    this._publish();

    if (typeof document !== 'undefined' && panel) {
      this.panel = document.createElement('div');

      Object.assign(this.panel.style, {
        position: 'fixed',
        top: '10px',
        right: '12px',
        color: '#fff',
        font: '12px/1.45 ui-monospace, Menlo, monospace',
        textShadow: '0 1px 3px #000a',
        whiteSpace: 'pre',
        pointerEvents: 'none',
        textAlign: 'right'
      });

      document.body.appendChild(this.panel);

      addEventListener('keydown', e => {
        if (e.key === 'v') {
          this.volumetric = !this.volumetric;
        }

        if (e.key === 'q') {
          const Q = [0.5, 0.75, 1];
          this.pass.scale =
            Q[(Q.indexOf(this.pass.scale) + 1) % 3];
          this.pass.resize();
        }

        if (e.key === 't') {
          this.timeScale =
            SPEEDS[(SPEEDS.indexOf(this.timeScale) + 1) % SPEEDS.length];
        }

        if (e.key === 'n') {
          this.simT += 6 * 3600;
          this.lastState = -1;
        }
      });
    }

    this._lights();
    this._text();
  }

  resize() {
    this.pass.resize();
  }

  _beginBuild() {
    this.builder.begin({
      cx: this.camera.position.x,
      cz: this.camera.position.z,
      state: this.state,
      ground: (x, z) => this.terrain.getHeight(x, z),
      driftX: -this.D.x,
      driftZ: -this.D.z
    });

    this.buildD = { x: this.D.x, z: this.D.z };
    this.buildStart = this.real;
  }

  _publish() {
    this.fieldTex.image.data.set(this.builder.front);
    this.fieldTex.needsUpdate = true;

    this.shownD = { ...this.buildD };

    this.pass.uniforms.uBoxMin.value.set(
      ...this.builder.boxMin
    );
  }

  _refreshLocal() {
    const st = this.state;
    const pf = st.profile;

    const zc = this.camera.position.y + ELEV0;
    const w = pf.wind(zc);

    const { nx, ny, nz, sx, sy, sz, y0 } = GRID;

    const b = this.builder.boxMin;

    const sh = {
      x: this.D.x - this.shownD.x,
      z: this.D.z - this.shownD.z
    };

    const i = Math.floor(
      (this.camera.position.x - sh.x - b[0]) / (sx / nx)
    );

    const j = Math.floor(
      (this.camera.position.y - y0) / (sy / ny)
    );

    const k = Math.floor(
      (this.camera.position.z - sh.z - b[2]) / (sz / nz)
    );

    let lwc = 0;
    let S = 0;

    if (
      i >= 0 && i < nx &&
      j >= 0 && j < ny &&
      k >= 0 && k < nz
    ) {
      const idx = (i + nx * (j + ny * k)) * 2;

      lwc = this.builder.front[idx] / 100;
      S = this.builder.front[idx + 1] / 30;
    }

    const Tw = pf.Tw(zc);
    const snow = Tw <= 0.3;

    this.local = {
      z: zc,
      T: pf.T(zc),
      Td: pf.Td(zc),
      RH: pf.RH(zc),
      Tw,
      wind: w,
      lwc,
      S: snow ? S : S / 0.45,
      snow,
      visibility: 3.9 / Math.max(
        1e-6,
        0.1875 * lwc +
        (S > 0 ? 0.0035 * Math.pow(S, 0.9) : 0)
      )
    };
  }

  update(dt) {
    dt = Math.min(dt, 0.1);

    this.real += dt;
    this.simT += dt * this.timeScale;

    if (this.real - this.lastState > 0.25) {
      this.state = this.sim.state(this.simT);
      this.lastState = this.real;

      this._refreshLocal();
      this._lights();
      this._text();
    }

    const w = this.state.profile.wind(1800);

    this.D.x += w.u * this.driftScale * dt;
    this.D.z += -w.v * this.driftScale * dt;

    if (!this.builder.job && this.real - this.buildStart > 2) {
      this._beginBuild();
    }

    if (this.builder.job && this.builder.step(3)) {
      this._publish();
    }

    const u = this.pass.uniforms;

    u.uShift.value.set(
      this.D.x - this.shownD.x,
      0,
      this.D.z - this.shownD.z
    );

    u.uWind.value.set(
      -this.D.x * 0.0042,
      0,
      -this.D.z * 0.0042
    );

    u.uTime.value = this.real;

    const L = this.local;

    const dens = L.S > 0.02
      ? clamp(
          Math.sqrt(L.S / (L.snow ? 2.5 : 4)),
          0.05,
          1
        )
      : 0;

    const surf = L.wind;

    this.precip.update(
      this.camera.position,
      dens,
      L.snow,
      [surf.u * 0.5, -surf.v * 0.5],
      this.real
    );
  }

  render() {
    if (this.volumetric) {
      this.pass.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  // ==========================================
  // SHARED ATMOSPHERIC LIGHTING
  // ==========================================

  _lights() {
    const st = this.state;
    const sun = sunAt(this.simT);

    const day = smooth(-4, 10, sun.elev);
    const cover = st.cover * (st.zBase < 3000 ? 1 : 0.5);
    const warm = 1 - smooth(2, 22, sun.elev);

    const u = this.pass.uniforms;

    // Atmospheric sky colors.
    const gray = new THREE.Vector3(
      0.50, 0.53, 0.58
    ).multiplyScalar(0.25 + 0.75 * day);

    const zen = new THREE.Vector3(
      lerp(0.01, 0.12, day),
      lerp(0.015, 0.28, day),
      lerp(0.04, 0.65, day)
    ).lerp(
      gray.clone().multiplyScalar(0.8),
      cover * 0.8
    );

    const hor = new THREE.Vector3(
      lerp(0.03, 0.55, day) + 0.35 * warm * day,
      lerp(0.04, 0.68, day) + 0.08 * warm * day,
      lerp(0.07, 0.84, day) - 0.15 * warm * day
    ).lerp(gray, cover * 0.85);

    // Shared atmospheric illumination.
    const ambient = hor.clone().multiplyScalar(
      0.55 + 0.1 * day
    );

    // Shared sunlight color.
    const sunTint = new THREE.Vector3(
      1.0,
      lerp(0.55, 0.93, 1 - warm),
      lerp(0.3, 0.82, 1 - warm)
    );

    const sunPower =
      smooth(-1, 8, sun.elev) *
      (1 - 0.55 * cover);

    // ========================================
    // CLOUD SHADER
    // Preserve existing cloud lighting.
    // ========================================

    u.uSkyZenith.value.copy(zen);
    u.uSkyHorizon.value.copy(hor);
    u.uAmbient.value.copy(ambient);

    u.uSunDir.value.set(...sun.dir);

    u.uSunColor.value.copy(sunTint)
      .multiplyScalar(1.3 * sunPower);

    // ========================================
    // THREE.JS TERRAIN LIGHTING
    // ========================================

    if (this.sun) {
      this.sun.position.set(
        sun.dir[0] * 1000,
        sun.dir[1] * 1000,
        sun.dir[2] * 1000
      );

      this.sun.color.copy(sunTint);

      this.sun.intensity =
        1.8 *
        smooth(-1, 8, sun.elev) *
        (1 - 0.6 * cover);
    }

    if (this.hemi) {
      // Sky light follows cloud shader sky.
      this.hemi.color.copy(zen);

      // Ground bounce follows atmospheric ambient.
      this.hemi.groundColor.copy(ambient);

      this.hemi.intensity =
        0.28 + 0.85 * day * (1 - 0.15 * cover);
    }

    // ========================================
    // FOG AND BACKGROUND
    // ========================================

    if (this.scene.fog) {
      this.scene.fog.color.setRGB(
        hor.x, hor.y, hor.z
      );

      this.scene.fog.near = 3000;

      this.scene.fog.far = lerp(
        26000,
        6000,
        clamp(
          (this.local.RH - 0.75) / 0.25,
          0, 1
        ) * 0.7 +
        clamp(this.local.S / 3, 0, 1) * 0.3
      );
    }

    if (
      this.scene.background &&
      this.scene.background.isColor
    ) {
      this.scene.background.setRGB(
        hor.x, hor.y, hor.z
      );
    }

    this.sunInfo = sun;
  }

  _text() {
    const st = this.state;
    const L = this.local;

    const F = c => (c * 9 / 5 + 32).toFixed(0);

    const day = Math.floor(this.simT / 86400) + 1;
    const hh = Math.floor(st.hod);
    const mm = Math.floor((st.hod % 1) * 60);

    const w = L.wind;

    const dir = COMPASS[
      Math.round(
        ((w.dir % 360) + 360) % 360 / 22.5
      ) % 16
    ];

    const precip = st.phase === 'none'
      ? 'none'
      : st.phase === 'snow'
        ? `snow ${st.snowCmH.toFixed(1)} cm/h (${st.S.toFixed(1)} mm/h water)`
        : `${st.phase} ${st.S.toFixed(1)} mm/h`;

    this.text = [
      `Dec ${day}  ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}   x${this.timeScale} (T speed, N +6 h, V volumetric ${this.volumetric ? 'on' : 'off'}, Q quality ${this.pass.scale})`,

      LABEL[st.regime] +
        (st.blend > 0.05 && st.blend < 0.95
          ? ' (changing)'
          : ''),

      `Base ${st.T.toFixed(1)}C / ${F(st.T)}F   dew point ${st.Td.toFixed(1)}C   humidity ${(st.RH * 100).toFixed(0)}%`,

      `Pressure ${st.pStn.toFixed(0)} hPa (sea level ${st.pmsl.toFixed(0)})   wet-bulb ${st.Tw.toFixed(1)}C`,

      `Wind ${dir} ${w.speed.toFixed(0)} m/s (${(w.speed * 2.237).toFixed(0)} mph) aloft`,

      `Precip: ${precip}`,

      `Freezing level ${Math.round(st.freezeLevel)} m   snow level ${Math.round(st.snowLevel)} m` +
        (st.cover > 0.3
          ? `   cloud ${Math.round(st.zBase)}-${Math.round(st.zTop)} m`
          : '') +
        (st.fogTop > 0
          ? `   valley fog to ${st.fogTop} m`
          : ''),

      `Here (${Math.round(L.z)} m): ${L.T.toFixed(1)}C, humidity ${(L.RH * 100).toFixed(0)}%, ` +
        (L.lwc > 0.02
          ? `in cloud, visibility ${Math.round(L.visibility)} m`
          : 'clear air') +
        (L.S > 0.02
          ? `, ${L.snow ? 'snowing' : 'raining'} ${L.S.toFixed(1)} mm/h`
          : '')
    ].join('\n');

    if (this.panel) {
      this.panel.textContent = this.text;
    }
  }

  stats() {
    const st = this.state;

    return `${LABEL[st.regime]} ${st.T.toFixed(0)}C RH ${(st.RH * 100).toFixed(0)}%`;
  }
}
