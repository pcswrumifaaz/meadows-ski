// Snow flakes / rain drops around the camera, animated entirely on the GPU. Density and phase come from the weather at the camera.
import * as THREE from 'three';
import { PRECIP_VERT, PRECIP_FRAG } from './shaders.js';

export class Precipitation {
  constructor(scene, count = 16000) {
    const pos = new Float32Array(count * 3); let s = 12345; const r = () => (s = (s * 16807) % 2147483647) / 2147483647; for (let i = 0; i < pos.length; i++) pos[i] = r();
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.uniforms = { uCamPos: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(70, 50, 70) }, uVel: { value: new THREE.Vector3(0, -1.2, 0) }, uTime: { value: 0 }, uSize: { value: 0.12 }, uDensity: { value: 0 }, uColor: { value: new THREE.Color(0.95, 0.97, 1) } };
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: PRECIP_VERT, fragmentShader: PRECIP_FRAG, uniforms: this.uniforms, transparent: true, depthWrite: false }));
    this.points.frustumCulled = false; this.points.visible = false; scene.add(this.points);
  }
  /** density 0..1, isSnow, wind = [vx, vz] (m/s at the skier), time in real seconds */
  update(camPos, density, isSnow, wind, time) {
    const u = this.uniforms; u.uCamPos.value.copy(camPos); u.uTime.value = time; u.uDensity.value = density; this.points.visible = density > 0.01;
    if (isSnow) { u.uVel.value.set(wind[0] * 0.6, -1.2, wind[1] * 0.6); u.uSize.value = 0.12; u.uColor.value.setRGB(0.95, 0.97, 1.0); }
    else { u.uVel.value.set(wind[0] * 0.5, -7, wind[1] * 0.5); u.uSize.value = 0.04; u.uColor.value.setRGB(0.62, 0.68, 0.78); }
  }
}
