// GLSL ES 3.00 for three.js ShaderMaterial with glslVersion GLSL3 (three adds the #version line and the standard matrix uniforms).
export const QUAD_VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Full-screen pass: scene colour + sky + raymarched cloud/fog/precipitation volume, depth-aware.
export const VOLUME_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler3D tField;      // R: liquid water (g/m3 / 2.55), G: precipitation (mm/h / 8.5)
uniform sampler3D tNoise;      // tileable detail noise
uniform mat4 uProjInv;
uniform mat4 uViewInv;
uniform vec3 uCamPos;
uniform vec3 uBoxMin;
uniform vec3 uBoxSize;
uniform vec3 uShift;           // how far the weather pattern has drifted since the field was built (m)
uniform vec3 uWind;            // detail-noise offset (noise units)
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uAmbient;
uniform float uTime;
uniform float uDensity;        // global extinction multiplier

float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (4.0 * 3.14159265 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
vec3 toSRGB(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }

vec2 rayBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax) {
  vec3 inv = 1.0 / (rd + vec3(1e-7));
  vec3 t0 = (bmin - ro) * inv, t1 = (bmax - ro) * inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  return vec2(max(max(tmin.x, tmin.y), tmin.z), min(min(tmax.x, tmax.y), tmax.z));
}

vec2 fieldAt(vec3 p) { return texture(tField, (p - uShift - uBoxMin) / uBoxSize).rg; }

vec3 skyColor(vec3 rd) {
  float h = clamp(rd.y, 0.0, 1.0);
  vec3 c = mix(uSkyHorizon, uSkyZenith, pow(h, 0.45));
  float s = max(dot(rd, uSunDir), 0.0);
  c += uSunColor * (pow(s, 700.0) * 5.0 + pow(s, 10.0) * 0.12);
  if (rd.y < 0.0) c = mix(uSkyHorizon, uSkyHorizon * 0.55, clamp(-rd.y * 4.0, 0.0, 1.0));
  return c;
}

void main() {
  vec3 sceneC = texture(tColor, vUv).rgb;
  float depth = texture(tDepth, vUv).r;
  vec2 ndc = vUv * 2.0 - 1.0;
  vec4 vFar = uProjInv * vec4(ndc, 1.0, 1.0); vFar /= vFar.w;
  vec3 rd = normalize((uViewInv * vFar).xyz - uCamPos);
  bool isSky = depth >= 0.99999;
  float tScene = 1.0e7;
  if (!isSky) { vec4 vP = uProjInv * vec4(ndc, depth * 2.0 - 1.0, 1.0); vP /= vP.w; tScene = length(vP.xyz); }
  vec3 base = isSky ? skyColor(rd) : sceneC;

  vec2 tb = rayBox(uCamPos, rd, uBoxMin, uBoxMin + uBoxSize);
  float t0 = max(tb.x, 0.0), t1 = min(tb.y, tScene);
  float T = 1.0; vec3 col = vec3(0.0);
  // Determine cloud interior once per pixel, not once per raymarch sample.
  vec3 cameraFieldUv = (uCamPos - uShift - uBoxMin) / uBoxSize;
  float cameraInField = step(0.0, cameraFieldUv.x) * step(cameraFieldUv.x, 1.0)
                      * step(0.0, cameraFieldUv.y) * step(cameraFieldUv.y, 1.0)
                      * step(0.0, cameraFieldUv.z) * step(cameraFieldUv.z, 1.0);
  float cameraLwc = fieldAt(uCamPos).r * 2.55 * cameraInField;
  float cameraInsideCloud = smoothstep(0.02, 0.12, cameraLwc);
  // Reduce extinction to one-fifteenth while the camera is inside a cloud.
  float cloudExtinction = mix(1.0, 1.0 / 15.0, cameraInsideCloud);
  if (t1 > t0) {
    float dt0 = clamp(t0 * 0.1, 2.0, 220.0);
    float t = t0 + hash12(gl_FragCoord.xy + fract(uTime) * 17.0) * dt0;
    for (int i = 0; i < 64; i++) {
      if (t >= t1 || T < 0.02) break;
      float dt = clamp(t * 0.1, 2.0, 220.0);
      vec3 p = uCamPos + rd * t;
      vec2 f = fieldAt(p);
      float lwc = f.r * 2.55, S = f.g * 8.5;
      if (lwc > 0.004 || S > 0.01) {
        // The field already contains true 3D billow geometry. Shader noise only adds
        // restrained density variation; it must not cut the volume into separate sheets.
        vec3 broadCoord = p * vec3(0.00015, 0.00015, 0.00015) + uWind * 0.070;
        vec3 fineCoord = p * vec3(0.00042, 0.00042, 0.00042) + uWind * 0.190;
        float broad3D = texture(tNoise, broadCoord).r;
        float fine3D = texture(tNoise, fineCoord).r;
        float cloudDetail = clamp(0.90 + (broad3D - 0.5) * 0.22 + (fine3D - 0.5) * 0.10, 0.78, 1.08);
        // Keep precipitation attenuation and views from outside cloud unchanged.
        float ext = (0.1875 * lwc * cloudDetail * cloudExtinction + 0.0035 * pow(S, 0.9)) * uDensity;
        // Approximate deeper self-shadowing along the sun ray: bright exposed tops,
        // shaded interiors and darker undersides give the cloud billows readable volume.
        vec2 shadowNear = fieldAt(p + uSunDir * 360.0);
        vec2 shadowFar = fieldAt(p + uSunDir * 900.0);
        float od = 0.1875 * 2.55 * (shadowNear.r * 360.0 + shadowFar.r * 900.0 * 0.72);
        float sunlight = exp(-od * 0.42);
        float cosT = dot(rd, uSunDir);
        float phase = mix(hg(cosT, 0.55), hg(cosT, -0.25), 0.35) * 12.566;
        vec3 lit = uAmbient * 0.78 + uSunColor * sunlight * phase;
        float a = 1.0 - exp(-ext * dt);
        col += T * a * lit;
        T *= 1.0 - a;
        t += dt;
      } else {
        t += dt * 1.6;
      }
    }
  }
  outColor = vec4(toSRGB(base * T + col), 1.0);
}`;

// Falling snow / rain: particles live in a box around the camera and wrap around it; positions come from time alone (no CPU work per frame).
export const PRECIP_VERT = /* glsl */`
uniform vec3 uCamPos;
uniform vec3 uBox;
uniform vec3 uVel;
uniform float uTime;
uniform float uSize;
uniform float uDensity;
out float vAlpha;
float h1(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
void main() {
  vec3 base = uCamPos - uBox * 0.5;
  vec3 world = base + mod(position * uBox + uVel * uTime - base, uBox);
  float keep = step(h1(position), uDensity);
  vec4 mv = viewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = keep * clamp(uSize * 260.0 / max(-mv.z, 0.5), 0.0, 9.0);
  vec3 e = abs((world - uCamPos) / (uBox * 0.5));
  vAlpha = keep * (1.0 - smoothstep(0.7, 1.0, max(e.x, max(e.y, e.z))));
}`;
export const PRECIP_FRAG = /* glsl */`
precision highp float;
in float vAlpha;
out vec4 outColor;
uniform vec3 uColor;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float a = smoothstep(1.0, 0.3, d) * vAlpha * 0.85;
  if (a < 0.01) discard;
  outColor = vec4(uColor, a);
}`;
