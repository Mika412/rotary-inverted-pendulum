/**
 * How the bench and the rig look: materials, light and the final picture.
 *
 * World units are millimetres, z up. One lamp casts shadows. The light of the
 * room comes from everywhere above, so how much of it reaches a spot is read from
 * a map of heights seen from above, averaged over small, middle and wide areas.
 * That gives soft shade under and between the parts for a few texture reads.
 * Reflections come from a studio made of glowing panels.
 */
import {
  BackSide,
  Color,
  CustomBlending,
  DoubleSide,
  FrontSide,
  MaxEquation,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshPhysicalMaterial,
  NoColorSpace,
  OneFactor,
  PlaneGeometry,
  PMREMGenerator,
  RGBADepthPacking,
  Scene,
  ShaderChunk,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  Vector2,
  Vector3,
  Vector4,
  type IUniform,
  type Material,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import rig from './rig.json' with { type: 'json' };

interface Spec {
  colour?: string;
  rough?: number;
  metal?: number;
  coat?: number;
  coatRough?: number;
  trans?: number;
  sss?: number;
  aniso?: number;
  radial?: boolean;
  bump?: number[];
  tex?: string;
  relief?: number;
  printed?: { layer: number; raster: number; up: string; rim: number };
  absorb?: [string, number] | null;
}
const SPECS = rig.materials as unknown as Record<string, Spec>;

/** One set per model piece, shared by all its materials and its shadow. */
export interface PieceUniforms extends Record<string, IUniform> {
  uCut: IUniform<Vector4>;
  uCutOn: IUniform<number>;
  uGlow: IUniform<number>;
  uDim: IUniform<number>;
  /** Row of a wire in the table of centre lines, its number of points, and the part of it that this cover hides. */
  uRow: IUniform<Vector4>;
}

export const pieceUniforms = (): PieceUniforms => ({
  uCut: { value: new Vector4(1, 0, 0, 0) },
  uCutOn: { value: 0 },
  uGlow: { value: 0 },
  uDim: { value: 0 },
  uRow: { value: new Vector4(0, 2, 0, 1) },
});

/** Shared by everything on the stage. */
export const stageUniforms = {
  uAmbient: { value: new Color(0.16, 0.17, 0.18) },
  uFloorLight: { value: new Color(0.1, 0.1, 0.1) },
  uBgIn: { value: new Color(1, 1, 1) },
  uBgOut: { value: new Color(1, 1, 1) },
  uBgAt: { value: new Vector4(0.5, 0.55, 1, 1) },
  uBgSize: { value: new Vector2(1, 1) },
  uAccent: { value: new Color('#ff7a1a') },
  /** Heights from above: middle x, y and width of the map, mm. */
  uSky: { value: null as Texture | null },
  uSkyAt: { value: new Vector4(0, 0, 400, 1024) },
  /** What is inside the box, small: colour and distance from the camera. */
  uHint: { value: null as Texture | null },
  uHintOn: { value: 0 },
  uTube: { value: null as Texture | null },
  uFar: { value: 900 },
  /** 1 while the small picture of the inside is drawn: distance goes where opacity would. */
  uPass: { value: 0 },
};

const TUBE = /* glsl */ `
#ifdef TUBE
uniform highp sampler2D uTube; uniform vec4 uRow;
vec3 tubeN; float tubeAt;
vec3 tubePoint() {
  // position.x: ring, y and z: cosine and sine round it
  float n = uRow.y, u = mix(uRow.z, uRow.w, clamp((position.x - 1.0) / (n - 1.0), 0.0, 1.0)) * (n - 1.0);
  int row = 2 * int(uRow.x), i = int(min(floor(u), n - 2.0));
  float f = u - float(i);
  vec4 a = texelFetch(uTube, ivec2(i, row), 0), b = texelFetch(uTube, ivec2(i + 1, row), 0), c = mix(a, b, f);
  vec3 p0 = texelFetch(uTube, ivec2(max(i - 1, 0), row), 0).xyz, p3 = texelFetch(uTube, ivec2(min(i + 2, int(n) - 1), row), 0).xyz;
  vec3 t = normalize(mix(b.xyz - p0, p3 - a.xyz, f));
  vec3 s = mix(texelFetch(uTube, ivec2(i, row + 1), 0).xyz, texelFetch(uTube, ivec2(i + 1, row + 1), 0).xyz, f);
  s = normalize(s - t * dot(s, t));
  vec3 o = s * position.y + cross(t, s) * position.z;
  bool lid = position.x < 0.5 || position.x > n + 0.5;
  tubeN = lid ? (position.x < 0.5 ? -t : t) : o;
  tubeAt = u;
  return c.xyz + (lid ? vec3(0.0) : o * c.w);
}
#endif
`;
const VERT_DECL = /* glsl */ `
varying vec3 vObj; varying vec3 vObjN; varying vec3 vW;
${TUBE}
`;
const VERT_BODY = /* glsl */ `
vObj = position; vObjN = normal;
#ifdef TUBE
  transformed = tubeP; vObj = vec3(tubeAt, position.yz); vObjN = tubeN;
#endif
#ifdef USE_INSTANCING
  vW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
`;
const FRAG_DECL = /* glsl */ `
varying vec3 vObj; varying vec3 vObjN; varying vec3 vW;
uniform float uCutOn, uGlow, uDim; uniform vec4 uCut;
`;
const FRAG_CLIP = /* glsl */ `
if (uCutOn > 0.5 && dot(vW, uCut.xyz) > uCut.w) discard;
`;

const LIGHT_DECL = /* glsl */ `
uniform vec3 uAmbient, uFloorLight, uAccent, uBgIn, uBgOut; uniform vec4 uBgAt, uSkyAt; uniform vec2 uBgSize;
uniform highp sampler2D uSky; uniform sampler2D uHint; uniform float uHintOn, uFar, uPass;
uniform mat3 normalMatrix;
float gLit = 0.0;
// Cubic instead of straight-line blending between the few big texels of a coarse level: no bands on walls.
vec4 skySmooth(vec2 uv, float lod) {
  float size = uSkyAt.w / exp2(floor(lod + 0.5));
  vec2 q = uv * size - 0.5, i = floor(q), f = q - i, g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0, w1 = (4.0 + 3.0 * f * f * f - 6.0 * f * f) / 6.0, w2 = (4.0 + 3.0 * g * g * g - 6.0 * g * g) / 6.0, w3 = f * f * f / 6.0;
  vec2 a = w0 + w1, b = w2 + w3, u = (i - 0.5 + w1 / a) / size, v = (i + 1.5 + w3 / b) / size;
  lod = floor(lod + 0.5);
  return a.y * (a.x * textureLod(uSky, vec2(u.x, u.y), lod) + b.x * textureLod(uSky, vec2(v.x, u.y), lod)) + b.y * (a.x * textureLod(uSky, vec2(u.x, v.y), lod) + b.x * textureLod(uSky, vec2(v.x, v.y), lod));
}
/** How much of the light from above reaches a spot: 0 to 1. */
float skyOpen(vec3 p, vec3 n) {
  float shut = 0.0, z = p.z + max(0.0, n.z) * 0.25;
  for (int i = 0; i < 4; i++) {
    float r = i == 0 ? 1.6 : i == 1 ? 6.0 : i == 2 ? 20.0 : 60.0;
    // looked at far enough out that a wall does not shade itself
    vec2 uv = (p.xy + n.xy * r * (i == 0 ? 2.0 : i == 1 ? 1.7 : i == 2 ? 1.2 : 0.8) - uSkyAt.xy) / uSkyAt.z + 0.5;
    vec4 m = skySmooth(uv, max(0.0, log2(r * uSkyAt.w / uSkyAt.z)));
    float h = m.x * 256.0, v = max(0.0, m.y * 65536.0 - h * h), d = h - z;
    float above = max(0.0, 0.5 * (d + sqrt(d * d + 0.64 * v)) - 0.05 * r);
    // light gets in under what hovers, the more the higher it is: the lowest point up there counts too
    float low = 256.0 * (1.0 - m.b / max(0.02, m.a));
    float under = r / (r + 1.3 * max(0.0, low - z - 0.4));
    above *= under * under;
    shut += (i == 0 ? 0.34 : i == 1 ? 0.40 : i == 2 ? 0.42 : 0.38) * above / r;
  }
  return 1.0 / (1.0 + shut);
}
vec3 stageBg() {
  vec2 q = (gl_FragCoord.xy / uBgSize - uBgAt.xy) * vec2(uBgSize.x / uBgSize.y, 1.0) / uBgAt.zw;
  return mix(uBgIn, uBgOut, smoothstep(0.0, 1.0, length(q)));
}
float hash1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
float noise1(float x) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(hash1(i), hash1(i + 1.0), f); }
float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// Direct light is diffuse only; what each light lets through also tells how open the spot is.
void RE_Direct_Soft(const in IncidentLight l, const in vec3 p, const in vec3 n, const in vec3 v, const in vec3 cn, const in PhysicalMaterial m, inout ReflectedLight r) {
  gLit = max(gLit, dot(l.color, vec3(0.3333)) / 3.14159);
  float d = dot(n, l.direction);
  #ifndef SOFT
  #define SOFT 0.0
  #endif
  d = max(0.0, (d + SOFT) / (1.0 + SOFT));
  r.directDiffuse += d * l.color * BRDF_Lambert(m.diffuseContribution);
}
#undef RE_Direct
#define RE_Direct RE_Direct_Soft
`;

const SURFACE = /* glsl */ `
#if defined(PRINTED)
{
  // Layer lines on the walls, the diagonal fill on flat faces.
  vec3 on = normalize(vObjN);
  float h = dot(vObj, PRINT_UP);
  float flat_ = smoothstep(0.75, 0.97, abs(dot(on, PRINT_UP)));
  float f = h / PRINT_LAYER, wf = fwidth(f);
  float near_ = 1.0 - smoothstep(0.25, 0.8, wf);
  vec3 side = abs(PRINT_UP.z) > 0.5 ? vec3(1.0, 1.0, 0.0) : vec3(1.0, 0.0, 1.0);
  // every layer is dead level; only how much it shines differs a little from one to the next
  float band = noise1(floor(f) * 7.31) * near_ + noise1(f * 0.21 + 31.0) * 0.5 * (1.0 - smoothstep(0.4, 1.6, wf * 0.21)) + 0.75 - 0.5 * near_;
  float g = dot(vObj, side * vec3(1.0, 1.0, -1.0) * 0.7071) / PRINT_RASTER;
  if (abs(PRINT_UP.z) > 0.5) g = (vObj.x - vObj.y) * 0.7071 / PRINT_RASTER;
  float wg = fwidth(g), nearg = 1.0 - smoothstep(0.25, 0.8, wg);
  float rband = noise1(g * 0.8) * nearg + noise1(g * 0.17 + 3.0) * 0.8 * (1.0 - smoothstep(0.4, 1.6, wg * 0.17));
  // the strands of the top layer, and through it those of the layer below, which run the other way
  float g2 = (vObj.x + vObj.y) * 0.7071 / PRINT_RASTER, wg2 = fwidth(g2), near2 = 1.0 - smoothstep(0.25, 0.8, wg2);
  float below = (0.5 + 0.5 * cos((fract(g2) - 0.5) * 6.28318)) * near2 * step(0.5, abs(PRINT_UP.z));
  float strand = (0.5 + 0.5 * cos((fract(g) - 0.5) * 6.28318)) * nearg;
  // now and then a strand catches the light
  float along = PRINT_UP.z > 0.5 ? (vObj.x + vObj.y) * 0.22 : vObj.z * 0.22;
  float spark = smoothstep(0.62, 0.95, noise3(vec3(floor(g) * 1.37, along, 2.0))) * nearg * flat_
              + smoothstep(0.62, 0.95, noise3(vec3(floor(f) * 1.91, (on.x > on.y ? vObj.y : vObj.x) * 0.06, 7.0))) * near_ * (1.0 - flat_);
  vec3 tilt = PRINT_UP * (sin((fract(f) - 0.5) * 3.14159) * 0.34 * near_ + (band - 1.0) * 0.07) * (1.0 - flat_)
            + normalize(vec3(1.0, -1.0, 0.0)) * (sin((fract(g) - 0.5) * 3.14159) * PRINT_FILL * nearg + (rband - 0.7) * 0.05) * flat_ * step(0.5, abs(PRINT_UP.z));
  normal = normalize(normal + normalMatrix * tilt);
  float tone = mix((band - 1.0) * 0.045, (rband - 0.7) * 0.05, flat_);
  #ifdef SILK
    tone += flat_ * (0.16 * (strand - 0.5) * nearg + 0.12 * (below - 0.5) * near2) + (1.0 - flat_) * 0.10 * (band - 1.0);
    roughnessFactor = clamp(roughnessFactor + 0.10 * (0.5 - spark), 0.12, 1.0);
    gSpark = spark;
  #endif
  diffuseColor.rgb *= 1.0 + tone;
  gTone = tone;
}
#elif defined(MAT)
{
  // Desk mat: a fine woven top, too small to see from afar.
  vec2 q = vW.xy * 2.4; float w = length(fwidth(q)), a = 1.0 - smoothstep(0.35, 1.1, w);
  float weave = sin(q.x * 6.2832) * sin(q.y * 6.2832);
  float worn = noise3(vec3(vW.xy * 0.02, 1.0)) - 0.5, speck = noise3(vec3(vW.xy * 1.7, 5.0)) - 0.5;
  normal = normalize(normal + normalMatrix * vec3(cos(q.x * 6.2832), cos(q.y * 6.2832), 0.0) * 0.10 * a);
  // printed with contour lines, like a map
  float hill = noise3(vec3(vW.xy * 0.011, 3.0)) * 6.0 + noise3(vec3(vW.xy * 0.027, 9.0)) * 1.4, wh = length(vec2(dFdx(hill), dFdy(hill))), px = 0.7 * length(fwidth(vW.xy));
  float line = 1.0 - smoothstep(-0.7, 0.7, (0.5 - abs(fract(hill) - 0.5)) / max(wh, 1e-4) - 0.45 / px);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.205, 0.215), line * 0.5 * smoothstep(0.012, 0.03, wh / px) * (1.0 - smoothstep(0.2, 0.5, wh)));
  diffuseColor.rgb *= 1.0 + 0.10 * weave * a + 0.05 * worn + 0.07 * speck * (1.0 - smoothstep(0.5, 1.6, length(fwidth(vW.xy * 1.7))));
}
#elif defined(TURNED)
{
  // Lathe rings: the highlight fans out from the middle.
  float r = length(vObj.xy), k = r * 9.0, w = fwidth(k);
  float n1 = (noise1(k) - 0.5) * (1.0 - smoothstep(0.4, 1.5, w)) + (noise1(k * 0.22 + 9.0) - 0.5) * 0.5;
  vec3 out_ = vec3(vObj.xy / max(r, 1e-3), 0.0);
  normal = normalize(normal + normalMatrix * out_ * n1 * 0.16 * TURNED * abs(normalize(vObjN).z));
}
#elif defined(BRUSHED)
{
  float k = vObj.z * 9.0, w = fwidth(k);
  normal = normalize(normal + normalMatrix * vec3(0.0, 0.0, 1.0) * (noise1(k) - 0.5) * 0.12 * BRUSHED * (1.0 - smoothstep(0.4, 1.5, w)) * (1.0 - abs(normalize(vObjN).z)));
}
#elif defined(BUMPY)
{
  vec3 q = vObj * BUMPY.x; float w = length(fwidth(q));
  float a = BUMPY.y * (1.0 - smoothstep(0.5, 1.8, w));
  if (a > 0.0) normal = normalize(normal + a * (vec3(noise3(q), noise3(q + 17.3), noise3(q + 41.7)) - 0.5));
}
#endif
if (uCutOn > 0.5 && !gl_FrontFacing) { normal = normalize(mat3(viewMatrix) * uCut.xyz); }
`;

const AFTER_LIGHTS = /* glsl */ `
float open_, occ;
{
  vec3 wn = normalize((vec4(geometryNormal, 0.0) * viewMatrix).xyz);
  open_ = skyOpen(vW, wn);
  occ = clamp(open_ * 0.86 + 0.14 * min(1.0, gLit), 0.0, 1.0);
  vec3 bounce = uFloorLight * mix(0.35, 1.0, open_);
  iblIrradiance = mix(bounce, uAmbient * open_, smoothstep(-0.9, 0.9, wn.z)) * PI;
  float shine = smoothstep(0.02, 0.62, occ);
  radiance *= mix(0.10, 1.12, shine) * mix(0.55, 1.0, min(1.0, gLit));
  #ifdef USE_CLEARCOAT
    clearcoatRadiance *= mix(0.08, 1.0, shine);
  #endif
}
`;

/** Printed shell: nearly opaque. Only what lies right behind the wall shows, as a soft darker patch. */
const SEE_THROUGH = /* glsl */ `
#ifdef SILK
{
  // Clear blue plastic: light runs inside the wall, so edges and thin places are paler and never quite dark.
  float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.5);
  totalSpecular *= 1.0 + 1.6 * gSpark;
  totalDiffuse += diffuseColor.rgb * (uAmbient * 0.55 * (0.35 + 0.65 * open_) + vec3(0.10) * gLit) * (0.35 + 0.9 * rim);
}
#endif
#ifdef SHELL
if (uHintOn > 0.5) {
  vec2 q = gl_FragCoord.xy / uBgSize; float sum = 0.0; vec3 c = vec3(0.0);
  float px = 3.2 / max(1.0, abs(vViewPosition.z)) * 2.35;
  for (int i = 0; i < 9; i++) {
    float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 9.0) * px;
    vec4 s = textureLod(uHint, q + vec2(cos(a), sin(a)) * r * vec2(uBgSize.y / uBgSize.x, 1.0), 0.0);
    float gap = s.a - abs(vViewPosition.z), w = s.a > 0.0 ? exp(-max(0.0, gap - 1.0) / 11.0) * step(-0.5, gap) : 0.0;
    c += s.rgb * w; sum += w;
  }
  float k = SHELL * sum / 9.0;
  if (sum > 0.0) totalDiffuse = mix(totalDiffuse, totalDiffuse * (0.34 + 1.1 * c / sum), k);
}
#endif
`;

const patched = new WeakSet<Material>();

interface PatchOptions {
  defines?: Record<string, string>;
  /** Numbers and colours that differ by material: passed as uniforms, so that materials share programs. */
  tuned?: Record<string, number | Color | Vector2 | Vector3>;
  floor?: boolean;
}

/**
 * Three's shadow lookup takes five samples, enough for the averaged frames of a
 * still picture. A wide radius, used while things move, gets twelve, each
 * compared at the depth of the surface under that sample so that a tilted
 * surface does not shade itself.
 */
const SOFT_SHADOW = /* glsl */ `
  if (frustumTest && shadowRadius > 4.0) {
    float radius = shadowRadius / shadowMapSize.x;
    float phi = interleavedGradientNoise(gl_FragCoord.xy) * PI2;
    shadow = 0.0;
    for (int i = 0; i < 12; i++) {
      vec2 o = vogelDiskSample(i, 12, phi) * radius;
      shadow += texture(shadowMap, vec3(shadowCoord.xy + o, shadowCoord.z + clamp(dot(slope, o), -0.02, 0.02)));
    }
    shadow /= 12.0;
  } else if (frustumTest) {`;
const SHADOWS = ShaderChunk.shadowmap_pars_fragment
  .replace('bool inFrustum =', `vec3 sx = dFdx(shadowCoord.xyz), sy = dFdy(shadowCoord.xyz);
      float det = sx.x * sy.y - sx.y * sy.x;
      vec2 slope = abs(det) < 1e-12 ? vec2(0.0) : vec2(sy.y * sx.z - sx.y * sy.z, sx.x * sy.z - sy.x * sx.z) / det;
      bool inFrustum =`)
  .replace('if ( frustumTest ) {', SOFT_SHADOW);

function patch(material: Material, u: PieceUniforms, key: string, o: PatchOptions = {}): void {
  if (patched.has(material)) return;
  patched.add(material);
  const tuned = Object.entries(o.tuned ?? {}).map(([k, value]) => ({ k, value, type: typeof value === 'number' ? 'float' : value instanceof Vector2 ? 'vec2' : 'vec3' }));
  const defines =
    Object.entries(o.defines ?? {}).map(([k, v]) => `#define ${k} ${v}\n`).join('') +
    tuned.map(({ k, type }) => `uniform ${type} u_${k};\n#define ${k} u_${k}\n`).join('');
  material.customProgramCacheKey = () => key + defines;
  material.onBeforeCompile = (s: WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, u, stageUniforms, Object.fromEntries(tuned.map(({ k, value }) => [`u_${k}`, { value }])));
    s.vertexShader = defines + s.vertexShader.replace('#include <common>', `#include <common>\n${VERT_DECL}`).replace('void main() {', `void main() {\n#ifdef TUBE\nvec3 tubeP = tubePoint();\n#endif`).replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n#ifdef TUBE\nobjectNormal = tubeN;\n#endif`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERT_BODY}`);
    let f = defines + s.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_DECL}`).replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FRAG_CLIP}`);
    f = f.replace('#include <shadowmap_pars_fragment>', SHADOWS);
    if (f.includes('#include <lights_fragment_begin>')) {
      f = f
        .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${LIGHT_DECL}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\nfloat gTone = 0.0, gSpark = 0.0;\n${SURFACE}`)
        .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>\n${AFTER_LIGHTS}`)
        .replace('#include <transmission_fragment>', SEE_THROUGH)
        .replace(
          '#include <opaque_fragment>',
          o.floor
            ? `outgoingLight = mix(outgoingLight, stageBg(), smoothstep(uFar * 0.45, uFar, length(vW.xy - vec2(0.0, -50.0))));
               #include <opaque_fragment>
               if (uPass > 0.5) gl_FragColor.a = vViewPosition.z;`
            : `if (uCutOn > 0.5 && !gl_FrontFacing) {
                 // sections are hatched, as on a drawing
                 vec3 e = vec3(1.0) - abs(uCut.xyz); float q = dot(vW, e * vec3(1.0, 1.0, 1.0)) / 2.6;
                 float line_ = smoothstep(0.30, 0.30 + fwidth(q), abs(fract(q) - 0.5)) * (1.0 - smoothstep(0.3, 0.9, fwidth(q)));
                 outgoingLight = CUT_COLOUR * mix(0.6, 1.0, occ) * (1.0 - 0.10 * line_);
               }
               outgoingLight = mix(outgoingLight, outgoingLight * 0.55 + stageBg() * 0.2, uDim);
               outgoingLight += uAccent * uGlow * (0.10 + 0.9 * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.0));
               #include <opaque_fragment>
               if (uPass > 0.5) gl_FragColor.a = vViewPosition.z;`
        );
    }
    s.fragmentShader = f;
  };
}


export class Look {
  private textures = new Map<string, Texture>();
  private loader: TextureLoader;
  private waiting: Promise<void>[] = [];

  constructor(private readonly folder: string, private readonly anisotropy: number) {
    this.loader = new TextureLoader();
  }

  private texture(file: string, colour: boolean): Texture {
    const key = file;
    const had = this.textures.get(key);
    if (had) return had;
    let t!: Texture;
    this.waiting.push(
      new Promise((done, fail) => {
        t = this.loader.load(this.folder + file, () => done(), undefined, () => fail(new Error(`assembly: ${file} did not load`)));
      })
    );
    t.flipY = false;
    t.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
    t.anisotropy = this.anisotropy;
    this.textures.set(key, t);
    return t;
  }

  /** Resolves when every picture asked for so far is in. */
  ready = (): Promise<unknown> => Promise.all(this.waiting);

  material(name: string, u: PieceUniforms, cable = false, canCut = false): MeshPhysicalMaterial {
    const s: Spec = SPECS[name] ?? { colour: '#ff00ff', rough: 0.5 };
    const m = new MeshPhysicalMaterial();
    m.name = name;
    const defines: Record<string, string> = {};
    const tuned: NonNullable<PatchOptions['tuned']> = { SOFT: 0 };
    if (cable) defines.TUBE = '1';
    if (s.tex) {
      m.map = this.texture(`${s.tex}_col.webp`, true);
      const orm = this.texture(`${s.tex}_orm.webp`, false);
      m.roughnessMap = m.metalnessMap = orm;
      m.roughness = m.metalness = 1;
      if (s.relief) {
        m.normalMap = this.texture(`${s.tex}_n.webp`, false);
        const k = s.tex === 'coin' ? 1.4 : 0.8;
        m.normalScale = new Vector2(k, -k);
      }
    } else {
      m.color = new Color(s.colour);
      m.roughness = Math.max(0.16, s.rough ?? 0.5);
      m.metalness = s.metal ?? 0;
    }
    if (s.coat) {
      m.clearcoat = s.coat;
      m.clearcoatRoughness = s.coatRough ?? 0.12;
    }
    const base = new Color(s.colour ?? '#888');
    if (s.printed) {
      defines.PRINTED = '1';
      tuned.PRINT_UP = s.printed.up === 'y' ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
      tuned.PRINT_LAYER = s.printed.layer;
      tuned.PRINT_RASTER = s.printed.raster;
      if (s.trans) {
        const arm = name.includes('arm');
        m.color = new Color(arm ? '#6ba2da' : '#639bd6');
        m.roughness = 0.3;
        m.specularIntensity = 1;
        m.clearcoat = 0.35;
        m.clearcoatRoughness = 0.22;
        defines.SILK = '1';
        tuned.PRINT_FILL = 0.26;
        defines.SHELL = arm ? '0.20' : '0.36';
        tuned.SOFT = 0.35;
        tuned.CUT_COLOUR = new Color('#a9cdf2');
      } else {
        m.color = new Color('#cbe000');
        tuned.PRINT_FILL = 0.08;
        m.roughness = 0.34;
        tuned.SOFT = 0.12;
        tuned.CUT_COLOUR = new Color('#e4f321');
        m.emissive = new Color('#a8bd00');
        m.emissiveIntensity = 0.05;
      }
    } else {
      if (s.radial) tuned.TURNED = s.aniso ?? 0.5;
      else if (s.aniso) tuned.BRUSHED = s.aniso;
      else if (s.bump && !cable) tuned.BUMPY = new Vector2(name === 'solder' ? 2.2 : 5, Math.min(0.5, s.bump[0]) * (name === 'solder' ? 0.55 : 0.16));
      if ((s.sss ?? 0) >= 0.2) tuned.SOFT = 0.25;
      tuned.CUT_COLOUR = base.clone().lerp(new Color(s.metal ? '#9a9da1' : '#777'), 0.4);
    }
    if (name === 'sleeve_clear') {
      m.transparent = true;
      m.opacity = 0.28;
      m.roughness = 0.12;
      m.depthWrite = false;
    }
    m.side = canCut ? DoubleSide : FrontSide;
    m.envMapIntensity = 1;
    patch(m, u, 'rig', { defines, tuned });
    return m;
  }

  shadow(u: PieceUniforms, cable: boolean): MeshDepthMaterial {
    const m = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
    patch(m, u, 'rig-shadow', { defines: cable ? { TUBE: '1' } : {} });
    return m;
  }

  /** The desk mat. */
  bench(u: PieceUniforms): MeshPhysicalMaterial {
    const m = new MeshPhysicalMaterial({ color: MAT, roughness: 0.8, specularIntensity: 0.4 });
    patch(m, u, 'floor', { floor: true, defines: { MAT: '1' }, tuned: { SOFT: 0 } });
    return m;
  }

  dispose(): void {
    for (const t of this.textures.values()) t.dispose();
  }
}

/** Colour of the desk mat. */
const MAT = new Color('#33363b');

/** Backdrop drawn first, so that the clear plastic has something to show. */
export function backdrop(): Mesh {
  const m = new ShaderMaterial({
    uniforms: stageUniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform vec3 uBgIn, uBgOut; uniform vec4 uBgAt; uniform vec2 uBgSize;
      void main() {
        vec2 q = (gl_FragCoord.xy / uBgSize - uBgAt.xy) * vec2(uBgSize.x / uBgSize.y, 1.0) / uBgAt.zw;
        gl_FragColor = vec4(mix(uBgIn, uBgOut, smoothstep(0.0, 1.0, length(q))), 0.0);
      }`,
  });
  const q = new Mesh(new PlaneGeometry(2, 2), m);
  q.frustumCulled = false;
  q.renderOrder = -10;
  return q;
}

/** Photo studio in a sphere: soft panels against mid grey, so metal has edges to reflect. */
export function studio(renderer: WebGLRenderer, dark: boolean): WebGLRenderTarget {
  const s = new Scene();
  const k = dark ? 0.8 : 1;
  const wall = new ShaderMaterial({
    side: BackSide,
    uniforms: { k: { value: k } },
    vertexShader: 'varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 d; uniform float k; void main() { float z = normalize(d).z; vec3 c = mix(vec3(0.30,0.305,0.315), vec3(0.66,0.68,0.70), smoothstep(-0.35, 0.35, z)) * mix(1.0, 0.62, smoothstep(0.45, 1.0, z)); float a = atan(d.y, d.x); c *= mix(0.30, 1.12, smoothstep(0.15, 0.75, 0.5 + 0.5 * sin(a * 3.0 + 0.9))) * (1.0 - smoothstep(0.25, 0.7, abs(z))) + smoothstep(0.25, 0.7, abs(z)); gl_FragColor = vec4(c * k, 1.0); }',
  });
  s.add(new Mesh(new SphereGeometry(500, 32, 16), wall));
  const panel = (x: number, y: number, z: number, w: number, h: number, power: number, tint: string) => {
    const c = new Color(tint).multiplyScalar(power * k);
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: c, side: DoubleSide }));
    m.position.set(x, y, z);
    m.up.set(0, 0, 1);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  panel(-170, -200, 250, 200, 170, 6.0, '#fff6ea');
  panel(290, -60, 90, 60, 330, 4.2, '#f1f7ff');
  panel(-300, 40, 70, 46, 300, 3.0, '#ffffff');
  panel(-90, 300, 190, 260, 70, 2.4, '#f6f9ff');
  panel(160, 260, 60, 50, 240, 2.2, '#ffffff');
  const g = new PMREMGenerator(renderer);
  const t = g.fromScene(s, 0.012, 1, 1000);
  g.dispose();
  s.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) { m.geometry.dispose(); (m.material as Material).dispose(); }
  });
  return t;
}

/** A colour on screen, back to the light that the tone curve turns into it. */
export function backdropLight(css: string, exposure: number): Color {
  const c = new Color(css);
  const peak = Math.max(c.r, c.g, c.b), s = 0.76, d = 1 - s;
  let k = 1;
  if (peak > s) k = ((d * d) / (1 - Math.min(peak, 0.995)) - d + s) / peak;
  return new Color((c.r * k + 0.04) / exposure, (c.g * k + 0.04) / exposure, (c.b * k + 0.04) / exposure);
}

/** Averages frames, then writes the picture with the Khronos neutral tone curve. */
const screenVertex = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
export const finalMaterial = (): ShaderMaterial =>
  new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { a: { value: null }, b: { value: null }, mixB: { value: 0 }, exposure: { value: 1 } },
    vertexShader: screenVertex,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform sampler2D a, b; uniform float mixB, exposure;
      vec3 neutral(vec3 c) {
        float x = min(c.r, min(c.g, c.b)); float o = x < 0.08 ? x - 6.25 * x * x : 0.04; c -= o;
        float p = max(c.r, max(c.g, c.b)); if (p < 0.76) return c;
        float d = 0.24, n = 1.0 - d * d / (p + d - 0.76); c *= n / p;
        return mix(c, vec3(n), 1.0 - 1.0 / (0.15 * (p - n) + 1.0));
      }
      void main() {
        vec3 c = mix(texture2D(a, vUv).rgb, texture2D(b, vUv).rgb, mixB) * exposure;
        c = neutral(max(c, 0.0));
        c = mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        c += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
export const averageMaterial = (): ShaderMaterial =>
  new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { now: { value: null }, sum: { value: null }, k: { value: 1 } },
    vertexShader: screenVertex,
    fragmentShader: 'varying vec2 vUv; uniform sampler2D now, sum; uniform float k; void main() { gl_FragColor = vec4(mix(texture2D(sum, vUv).rgb, min(texture2D(now, vUv).rgb, vec3(24.0)), k), 1.0); }',
  });

/** Height of whatever is on top, seen from above, and its square. */
export const heightMaterial = (u: PieceUniforms, cable: boolean): ShaderMaterial =>
  new ShaderMaterial({
    side: DoubleSide,
    // the highest and the lowest point over each spot, in one go
    blending: CustomBlending,
    blendEquation: MaxEquation,
    blendSrc: OneFactor,
    blendDst: OneFactor,
    depthTest: false,
    depthWrite: false,
    defines: cable ? { TUBE: 1 } : {},
    uniforms: { uTube: stageUniforms.uTube, uRow: u.uRow },
    vertexShader: `${TUBE}
      varying float vZ;
      void main() {
        #ifdef TUBE
          vec3 p = tubePoint();
        #else
          vec3 p = position;
        #endif
        vec4 w = modelMatrix * vec4(p, 1.0);
        vZ = w.z;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: 'varying float vZ; void main() { float z = clamp(vZ, 0.0, 255.0) / 256.0; gl_FragColor = vec4(z, z * z, 1.0 - z, 1.0); }',
  });
