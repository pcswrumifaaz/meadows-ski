
 // GLSL ES 3.00 for Three.js ShaderMaterial with GLSL3.
export const QUAD_VERT = /* glsl */`
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// Full-screen atmospheric pass with screen-space directional terrain lighting.
export const VOLUME_FRAG = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler3D tField;
uniform sampler3D tNoise;

uniform mat4 uProjInv;
uniform mat4 uViewInv;

uniform vec3 uCamPos;
uniform vec3 uBoxMin;
uniform vec3 uBoxSize;
uniform vec3 uShift;
uniform vec3 uWind;

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uAmbient;

uniform float uTime;
uniform float uDensity;

// --------------------------------------------------
// Helpers
// --------------------------------------------------

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) /
    (4.0 * 3.14159265 *
    pow(1.0 + g2 - 2.0 * g * c, 1.5));
}

vec3 toSRGB(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(
    c * 12.92,
    1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
    step(vec3(0.0031308), c)
  );
}

vec2 rayBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax) {
  vec3 inv = 1.0 / (rd + vec3(1e-7));

  vec3 t0 = (bmin - ro) * inv;
  vec3 t1 = (bmax - ro) * inv;

  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);

  return vec2(
    max(max(tmin.x, tmin.y), tmin.z),
    min(min(tmax.x, tmax.y), tmax.z)
  );
}

vec2 fieldAt(vec3 p) {
  vec3 uvw = (p - uShift - uBoxMin) / uBoxSize;
  return texture(tField, uvw).rg;
}

// --------------------------------------------------
// Reconstruct world position from depth
// --------------------------------------------------

vec3 worldPosition(vec2 uv, float depth) {
  vec4 clip = vec4(
    uv * 2.0 - 1.0,
    depth * 2.0 - 1.0,
    1.0
  );

  vec4 viewPos = uProjInv * clip;
  viewPos /= viewPos.w;

  return (uViewInv * viewPos).xyz;
}

// Reconstruct a screen-space terrain normal.
// Uses neighboring depth samples.
vec3 terrainNormal(vec2 uv, float depth) {
  vec2 px = 1.0 / vec2(textureSize(tDepth, 0));

  vec3 center = worldPosition(uv, depth);

  float depthX = texture(
    tDepth, uv + vec2(px.x, 0.0)
  ).r;

  float depthY = texture(
    tDepth, uv + vec2(0.0, px.y)
  ).r;

  vec3 right = worldPosition(
    uv + vec2(px.x, 0.0), depthX
  ) - center;

  vec3 up = worldPosition(
    uv + vec2(0.0, px.y), depthY
  ) - center;

  vec3 normal = normalize(cross(right, up));

  // Face the camera.
  vec3 viewDir = normalize(uCamPos - center);

  if (dot(normal, viewDir) < 0.0) {
    normal = -normal;
  }

  return normal;
}

// --------------------------------------------------
// Sky
// --------------------------------------------------

vec3 skyColor(vec3 rd) {
  float h = clamp(rd.y, 0.0, 1.0);

  vec3 c = mix(
    uSkyHorizon,
    uSkyZenith,
    pow(h, 0.45)
  );

  float s = max(dot(rd, normalize(uSunDir)), 0.0);

  c += uSunColor * (
    pow(s, 700.0) * 5.0 +
    pow(s, 10.0) * 0.12
  );

  if (rd.y < 0.0) {
    c = mix(
      uSkyHorizon,
      uSkyHorizon * 0.55,
      clamp(-rd.y * 4.0, 0.0, 1.0)
    );
  }

  return c;
}

// --------------------------------------------------
// Directional terrain lighting
// --------------------------------------------------

vec3 lightTerrain(vec3 sceneC, vec2 uv, float depth) {
  vec3 worldPos = worldPosition(uv, depth);
  vec3 normal = terrainNormal(uv, depth);

  vec3 sunDir = normalize(uSunDir);

  float sunFacing = max(dot(normal, sunDir), 0.0);

  // Directional sunlight.
  float direct = sunFacing;

  // Ambient fill keeps shaded mountain slopes visible.
  float ambient = 0.35;

  // Approximate cloud shadowing using the weather field.
  vec2 cloud = fieldAt(worldPos + sunDir * 500.0);

  float cloudAmount = clamp(cloud.r * 2.55 / 0.20, 0.0, 1.0);

  float sunlight = mix(
    1.0,
    0.38,
    cloudAmount * 0.65
  );

  float lighting = ambient + direct * sunlight * 0.75;

  // Keep lighting from becoming excessively bright or dark.
  lighting = clamp(lighting, 0.35, 1.35);

  return sceneC * lighting;
}

// --------------------------------------------------
// Main atmospheric rendering
// --------------------------------------------------

void main() {
  vec3 sceneC = texture(tColor, vUv).rgb;

  float depth = texture(tDepth, vUv).r;

  vec2 ndc = vUv * 2.0 - 1.0;

  vec4 vFar = uProjInv * vec4(ndc, 1.0, 1.0);
  vFar /= vFar.w;

  vec3 rd = normalize(
    (uViewInv * vFar).xyz - uCamPos
  );

  bool isSky = depth >= 0.99999;

  float tScene = 1.0e7;

  vec3 base;

  if (isSky) {
    base = skyColor(rd);
  } else {
    vec4 vP = uProjInv * vec4(
      ndc,
      depth * 2.0 - 1.0,
      1.0
    );

    vP /= vP.w;

    tScene = length(vP.xyz);

    // Apply directional lighting to terrain.
    base = lightTerrain(sceneC, vUv, depth);
  }

  // ------------------------------------------------
  // Volumetric clouds, fog and precipitation
  // ------------------------------------------------

  vec2 tb = rayBox(
    uCamPos,
    rd,
    uBoxMin,
    uBoxMin + uBoxSize
  );

  float t0 = max(tb.x, 0.0);
  float t1 = min(tb.y, tScene);

  float T = 1.0;
  vec3 col = vec3(0.0);

  if (t1 > t0) {
    float dt0 = clamp(t0 * 0.1, 2.0, 220.0);

    float t = t0 +
      hash12(gl_FragCoord.xy + fract(uTime) * 17.0) * dt0;

    for (int i = 0; i < 96; i++) {
      if (t >= t1 || T < 0.02) break;

      float dt = clamp(t * 0.1, 2.0, 220.0);

      vec3 p = uCamPos + rd * t;

      vec2 f = fieldAt(p);

      float lwc = f.r * 2.55;
      float S = f.g * 8.5;

      if (lwc > 0.004 || S > 0.01) {
        float n1 = texture(
          tNoise,
          p * 0.0042 + uWind
        ).r;

        float n2 = texture(
          tNoise,
          p * 0.019 + uWind * 4.5238
        ).r;

        float detail = clamp(
          0.25 + 1.5 * (0.65 * n1 + 0.35 * n2),
          0.0,
          1.7
        );

        float ext = (
          0.1875 * lwc * detail +
          0.0035 * pow(S, 0.9)
        ) * uDensity;

        vec2 fl = fieldAt(p + uSunDir * 220.0);

        float od =
          0.1875 * fl.r * 2.55 * 220.0 * 2.0;

        float cosT = dot(rd, normalize(uSunDir));

        float phase = mix(
          hg(cosT, 0.55),
          hg(cosT, -0.25),
          0.35
        ) * 12.566;

        vec3 lit =
          uAmbient +
          uSunColor * exp(-od * 0.5) * phase;

        float a = 1.0 - exp(-ext * dt);

        col += T * a * lit;
        T *= 1.0 - a;

        t += dt;
      } else {
        t += dt * 1.6;
      }
    }
  }

  vec3 finalColor = base * T + col;

  outColor = vec4(toSRGB(finalColor), 1.0);
}`;

// --------------------------------------------------
// Falling snow / rain particles
// --------------------------------------------------

export const PRECIP_VERT = /* glsl */`
uniform vec3 uCamPos;
uniform vec3 uBox;
uniform vec3 uVel;
uniform float uTime;
uniform float uSize;
uniform float uDensity;

out float vAlpha;

float h1(vec3 p) {
  return fract(
    sin(dot(p, vec3(12.9898, 78.233, 37.719)))
    * 43758.5453
  );
}

void main() {
  vec3 base = uCamPos - uBox * 0.5;

  vec3 world = base + mod(
    position * uBox + uVel * uTime - base,
    uBox
  );

  float keep = step(h1(position), uDensity);

  vec4 mv = viewMatrix * vec4(world, 1.0);

  gl_Position = projectionMatrix * mv;

  gl_PointSize = keep * clamp(
    uSize * 260.0 / max(-mv.z, 0.5),
    0.0,
    9.0
  );

  vec3 e = abs(
    (world - uCamPos) / (uBox * 0.5)
  );

  vAlpha = keep * (
    1.0 - smoothstep(
      0.7,
      1.0,
      max(e.x, max(e.y, e.z))
    )
  );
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
