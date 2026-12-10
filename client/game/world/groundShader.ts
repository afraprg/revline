// Ground surfacing shared by roads, pavements and terrain. Patches a standard PBR material with
// world-space procedural detail (so it never repeats or stretches) and with wetness: when it rains
// surfaces darken, turn glossy and collect mirror-flat puddles in the low-frequency hollows.

import * as THREE from 'three';

export type GroundKind = 'asphalt' | 'paving' | 'terrain' | 'concrete';

export interface GroundUniforms { wet: { value: number } }

/**
 * Optional photographic detail per surface kind (a generated, tiling albedo plus maps derived
 * from it). Off by default; client/game/assets switches it on when a file has loaded, and every
 * material of that kind picks it up through these shared uniform objects.
 */
const TEX: Record<GroundKind, { map: { value: THREE.Texture | null }; derived: { value: THREE.Texture | null }; on: { value: number }; scale: { value: number }; mean: { value: number } }> = {
  asphalt: { map: { value: null }, derived: { value: null }, on: { value: 0 }, scale: { value: 0.2 }, mean: { value: 0.5 } },
  paving: { map: { value: null }, derived: { value: null }, on: { value: 0 }, scale: { value: 0.2 }, mean: { value: 0.5 } },
  terrain: { map: { value: null }, derived: { value: null }, on: { value: 0 }, scale: { value: 0.2 }, mean: { value: 0.5 } },
  concrete: { map: { value: null }, derived: { value: null }, on: { value: 0 }, scale: { value: 0.2 }, mean: { value: 0.5 } },
};

export function setGroundTexture(kind: GroundKind, map: THREE.Texture | null, derived: THREE.Texture | null, metres = 5, mean = 0.5) {
  const t = TEX[kind];
  t.map.value = map;
  t.derived.value = derived;
  t.scale.value = 1 / metres;
  t.mean.value = mean;
  t.on.value = map && derived ? 1 : 0;
}

const COMMON = /* glsl */ `
  varying vec3 vWorld;
  uniform float uWet;
  uniform sampler2D uTex; uniform sampler2D uTexD; uniform float uTexOn; uniform float uTexScale; uniform float uTexMean;
  float gPuddle; float gWetK; float gEnvK; vec2 gTexN;
  float gh21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float gnoise(vec2 p){ vec2 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u);
    return mix(mix(gh21(i), gh21(i + vec2(1.0, 0.0)), u.x), mix(gh21(i + vec2(0.0, 1.0)), gh21(i + vec2(1.0, 1.0)), u.x), u.y); }
  float gfbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * gnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;

const DETAIL: Record<GroundKind, string> = {
  asphalt: /* glsl */ `
    // Aggregate: fine stone chips, visible close up and averaged away at distance.
    float chips = gh21(floor(w * 55.0)) * 0.6 + gh21(floor(w * 21.0)) * 0.4;
    diffuseColor.rgb *= mix(1.0, 0.8 + 0.42 * chips, near);
    // Decades of patching and resurfacing: large panels of slightly different tar.
    vec2 pc = floor(w / vec2(9.0, 14.0)), pq = fract(w / vec2(9.0, 14.0));
    float pr = gh21(pc);
    float repair = step(0.78, pr) * step(0.15, pq.x) * step(pq.x, 0.2 + 0.6 * gh21(pc + 1.0)) * step(0.1, pq.y) * step(pq.y, 0.3 + 0.6 * gh21(pc + 2.0));
    diffuseColor.rgb *= mix(1.0, 0.72 + 0.22 * gh21(pc + 3.0), repair * mid);
    // Broad tonal drift, tyre polish and oil drips.
    float drift = gfbm(w * 0.06);
    diffuseColor.rgb *= 0.86 + 0.3 * drift;
    float oil = smoothstep(0.7, 0.82, gnoise(w * 0.9)) * smoothstep(0.55, 0.7, gnoise(w * 0.13 + 40.0));
    diffuseColor.rgb *= 1.0 - 0.45 * oil * mid;
    gRoughAdd = -0.04 * oil * mid;
    // Cast-iron manhole and inspection covers.
    vec2 mc = floor(w / 34.0);
    vec2 mp = (vec2(gh21(mc + 5.0), gh21(mc + 9.0)) * 0.7 + 0.15) * 34.0;
    float md = length(fract(w / 34.0) * 34.0 - mp);
    float cover = (1.0 - smoothstep(0.33, 0.35, md)) * step(0.4, gh21(mc + 2.0)) * mid;
    vec2 grid = fract((fract(w / 34.0) * 34.0 - mp) * 9.0);
    float tread = step(0.28, grid.x) * step(0.28, grid.y);
    vec3 iron = vec3(0.1, 0.095, 0.09) * (0.75 + 0.5 * tread * near) * (1.0 - 0.5 * smoothstep(0.27, 0.29, md) * (1.0 - smoothstep(0.3, 0.31, md)));
    diffuseColor.rgb = mix(diffuseColor.rgb, iron, cover);
    gRoughAdd = mix(gRoughAdd, -0.35, cover);
  `,
  paving: /* glsl */ `
    diffuseColor.rgb *= 0.82 + 0.3 * gfbm(w * 0.09);
    diffuseColor.rgb *= mix(1.0, 0.9 + 0.2 * gh21(floor(w * 30.0)), near);
    float gum = smoothstep(0.86, 0.9, gnoise(w * 3.1)) * smoothstep(0.5, 0.7, gnoise(w * 0.4));
    diffuseColor.rgb *= 1.0 - 0.3 * gum * near;
    gRoughAdd = 0.0;
  `,
  concrete: /* glsl */ `
    diffuseColor.rgb *= 0.84 + 0.3 * gfbm(w * 0.12);
    diffuseColor.rgb *= mix(1.0, 0.92 + 0.16 * gh21(floor(w * 24.0)), near);
    gRoughAdd = 0.0;
  `,
  terrain: /* glsl */ `
    // Meadow: broad patches of longer and drier grass, then blades and clover close to the camera.
    float broad = gfbm(w * 0.035);
    float mid2 = gfbm(w * 0.35 + 9.0);
    diffuseColor.rgb *= (0.74 + 0.5 * broad) * mix(1.0, 0.82 + 0.36 * mid2, mid);
    float blades = gh21(floor(w * vec2(31.0, 17.0))) * 0.5 + gh21(floor(w * vec2(19.0, 33.0))) * 0.5;
    diffuseColor.rgb *= mix(1.0, 0.78 + 0.44 * blades, near);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.12, 1.05, 0.72), smoothstep(0.55, 0.75, gfbm(w * 0.02 + 31.0)) * 0.5);
    gRoughAdd = 0.0;
  `,
};

/**
 * @param kind which surface detail to draw
 * @param uniforms shared wetness uniform (one object for the whole city)
 * @param puddles how readily the surface pools water (0 none .. 1 road)
 */
export function groundMaterial(mat: THREE.MeshStandardMaterial, kind: GroundKind, uniforms: GroundUniforms, puddles = 1): THREE.MeshStandardMaterial {
  const baseRough = mat.roughness;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWet = uniforms.wet;
    const tx = TEX[kind];
    sh.uniforms.uTex = tx.map; sh.uniforms.uTexD = tx.derived; sh.uniforms.uTexOn = tx.on; sh.uniforms.uTexScale = tx.scale; sh.uniforms.uTexMean = tx.mean;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${COMMON}\nfloat gRoughAdd;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 w = vWorld.xz;
          float px = max(fwidth(w.x), fwidth(w.y));
          float near = smoothstep(0.12, 0.015, px);
          float mid = smoothstep(1.6, 0.2, px);
          ${DETAIL[kind]}
          gTexN = vec2(0.0);
          if (uTexOn > 0.5) {
            // Generated surface photo: two scales, the larger one rotated, so the tile never reads as a grid.
            vec2 uvA = w * uTexScale, uvB = mat2(0.8, -0.6, 0.6, 0.8) * w * uTexScale * 0.31;
            vec3 ta = texture2D(uTex, uvA).rgb, tb = texture2D(uTex, uvB).rgb;
            vec3 tone = mix(tb, ta, mix(0.35 + 0.4 * near, 1.0, ${kind === 'paving' ? '1.0' : '0.0'})) / max(uTexMean, 0.02);
            diffuseColor.rgb *= mix(vec3(1.0), clamp(tone, 0.45, 1.75), mid);
            vec3 dv = texture2D(uTexD, uvA).rgb;
            gTexN = (dv.rg * 2.0 - 1.0) * mid;
            gRoughAdd += (dv.b - 0.5) * 0.35 * mid;
          }
          // Water: hollows fill first, and everything darkens as it soaks.
          float hollow = smoothstep(0.52, 0.68, gfbm(w * 0.11 + 5.0)) * ${puddles.toFixed(2)};
          gPuddle = uWet * hollow * smoothstep(0.25, 0.9, uWet);
          gWetK = uWet * (0.55 + 0.45 * hollow);
          gEnvK = mix(mix(0.5, 0.3, uWet), 0.8, gPuddle);
          diffuseColor.rgb *= mix(1.0, ${kind === 'terrain' ? '0.72' : '0.36'}, gWetK);
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + gRoughAdd, 0.04, 1.0);
        roughnessFactor = mix(roughnessFactor, ${kind === 'terrain' ? '0.55' : '0.2'}, gWetK * ${kind === 'terrain' ? '0.5' : '0.85'});
        // Standing water is glossy but never a perfect mirror: raindrops keep breaking it up.
        roughnessFactor = mix(roughnessFactor, 0.07, gPuddle);`)
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#if defined( RE_IndirectSpecular )\nradiance *= gEnvK;\n#endif')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = normalize(normal + (viewMatrix * vec4(gTexN.x, 0.0, gTexN.y, 0.0)).xyz * 0.55);
        {
          vec2 rp = vWorld.xz * 3.1;
          vec2 ripple = vec2(gnoise(rp) - 0.5, gnoise(rp + 21.7) - 0.5) * 0.16 * uWet;
          normal = normalize(mix(normal, nonPerturbedNormal, gPuddle * 0.85) + (viewMatrix * vec4(ripple.x, 0.0, ripple.y, 0.0)).xyz * gPuddle);
        }`);
  };
  mat.customProgramCacheKey = () => `ground4-${kind}-${puddles}-${baseRough}`;
  return mat;
}
