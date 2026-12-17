import { Scene } from "@babylonjs/core/scene";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Effect } from "@babylonjs/core/Materials/effect";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";

export function createMeadowsScene(engine) {
const scene = new Scene(engine);
  // Match the Three.js project coordinate convention exactly: +X east, +Y up, -Z north.
  // Babylon defaults to left-handed coordinates, which makes the map orientation disagree
  // with the existing terrain, tree and lift data. Set this before creating any scene meshes.
  scene.useRightHandedSystem = true;
  // Alpine daylight: cool open-sky ambience, a warm directional sun, and
  // distance haze that gently merges the far ridges into the sky.
  scene.clearColor = new Color4(0.70, 0.82, 0.94, 1);
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogDensity = 0.000010;
  scene.fogColor = new Color3(0.70, 0.82, 0.94);
  scene.imageProcessingConfiguration.toneMappingEnabled = true;
  scene.imageProcessingConfiguration.toneMappingType = 1; // ACES
  scene.imageProcessingConfiguration.exposure = 1.02;
  scene.imageProcessingConfiguration.contrast = 1.16;

  // Procedural clear-sky atmosphere: blue zenith, bright hazy horizon,
  // a warm solar aureole and a compact sun disc. No cloud layer is rendered.
  Effect.ShadersStore.meadowsAtmosphereVertexShader = `
    precision highp float;
    attribute vec3 position;
    uniform mat4 world;
    uniform mat4 worldViewProjection;
    varying vec3 vSkyDirection;
    void main(void) {
      vSkyDirection = normalize(position);
      gl_Position = worldViewProjection * vec4(position, 1.0);
    }
  `;
  Effect.ShadersStore.meadowsAtmosphereFragmentShader = `
    precision highp float;
    varying vec3 vSkyDirection;
    uniform vec3 sunDirection;
    void main(void) {
      vec3 ray = normalize(vSkyDirection);
      float elevation = clamp(ray.y, -0.04, 1.0);
      float horizon = exp(-max(elevation, 0.0) * 8.0);
      float zenith = pow(clamp(elevation, 0.0, 1.0), 0.62);
      vec3 horizonColor = vec3(0.72, 0.82, 0.93);
      vec3 zenithColor = vec3(0.105, 0.255, 0.48);
      vec3 skyColor = mix(horizonColor, zenithColor, zenith);
      skyColor = mix(skyColor, vec3(0.53, 0.68, 0.82), horizon * 0.22);

      float sunDot = max(dot(ray, normalize(sunDirection)), 0.0);
      float sunAngle = acos(clamp(sunDot, -1.0, 1.0));
      float aureole = exp(-sunAngle * 30.0);
      float outerGlow = exp(-sunAngle * 7.5);
      float disc = 1.0 - smoothstep(0.0042, 0.0058, sunAngle);
      skyColor += vec3(0.24, 0.16, 0.075) * aureole;
      skyColor += vec3(0.055, 0.075, 0.11) * outerGlow;
      skyColor = mix(skyColor, vec3(1.0, 0.91, 0.73), disc);
      gl_FragColor = vec4(skyColor, 1.0);
    }
  `;
  const skyMaterial = new ShaderMaterial("clear-atmosphere", scene,
    { vertex: "meadowsAtmosphere", fragment: "meadowsAtmosphere" },
    { attributes: ["position"], uniforms: ["world", "worldViewProjection", "sunDirection"] });
  skyMaterial.backFaceCulling = false;
  skyMaterial.disableDepthWrite = true;
  skyMaterial.disableLighting = true;
  skyMaterial.fogEnabled = false;
  const skyDome = MeshBuilder.CreateSphere("clear-sky-dome",
    { diameter: 36000, segments: 48 }, scene);
  skyDome.material = skyMaterial;
  skyDome.isPickable = false;
  skyDome.alwaysSelectAsActiveMesh = true;
  const sunDirection = new Vector3(0.56, 0.70, -0.44).normalize();
  skyMaterial.setVector3("sunDirection", sunDirection);
  return { scene, skyDome, skyMaterial, sunDirection };
}
