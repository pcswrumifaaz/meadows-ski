// Renders the scene to an offscreen target (colour + depth), then draws a full-screen pass that adds sky and the raymarched weather volume.
import * as THREE from 'three';
import { QUAD_VERT, VOLUME_FRAG } from './shaders.js';
import { GRID } from './CloudField.js';

export class VolumetricPass {
  constructor(renderer, scene, camera, fieldTex, noiseTex) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.scale = 0.9; this.rt = null;
    const v3 = () => ({ value: new THREE.Vector3() });
    this.uniforms = { tColor: { value: null }, tDepth: { value: null }, tField: { value: fieldTex }, tNoise: { value: noiseTex },
      uProjInv: { value: camera.projectionMatrixInverse }, uViewInv: { value: camera.matrixWorld }, uCamPos: v3(), uBoxMin: v3(), uBoxSize: { value: new THREE.Vector3(GRID.sx, GRID.sy, GRID.sz) },
      uShift: v3(), uWind: v3(), uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: v3(), uSkyZenith: v3(), uSkyHorizon: v3(), uAmbient: v3(), uTime: { value: 0 }, uDensity: { value: 1 } };
    this.material = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: VOLUME_FRAG, uniforms: this.uniforms, depthTest: false, depthWrite: false });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material); this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene(); this.quadScene.add(this.quad); this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.resize();
  }
  resize() {
    const v = new THREE.Vector2(); this.renderer.getDrawingBufferSize(v);
    const w = Math.max(2, Math.round(v.x * this.scale)), h = Math.max(2, Math.round(v.y * this.scale));
    if (this.rt && this.rt.width === w && this.rt.height === h) return;
    this.rt?.dispose(); this.rt?.depthTexture?.dispose();
    const depth = new THREE.DepthTexture(w, h);
    this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthTexture: depth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.uniforms.tColor.value = this.rt.texture; this.uniforms.tDepth.value = depth;
  }
  render() {
    const r = this.renderer;
    r.setRenderTarget(this.rt); r.render(this.scene, this.camera); r.setRenderTarget(null);
    this.camera.getWorldPosition(this.uniforms.uCamPos.value);
    r.render(this.quadScene, this.quadCam);
  }
}
