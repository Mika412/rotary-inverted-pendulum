/**
 * How the rig looks: materials, studio light and the final picture.
 *
 * World units are millimetres, z up. Diffuse light comes only from a few
 * directional lights with shadows, a key and a sampled sky dome. While the
 * camera rests, `scene.ts` moves those lights a little each frame and averages
 * the frames, which turns them into soft area light with real contact shadows.
 * Reflections come from a studio made of glowing panels.
 */
import {
  BackSide,
  Color,
  DoubleSide,
  FrontSide,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshPhysicalMaterial,
  NoColorSpace,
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
  type WebGLRenderTarget,
} from 'three';
import rig from './rig.json';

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
  uFade: IUniform<number>;
  uReveal: IUniform<number>;
  uCut: IUniform<Vector4>;
  uCutOn: IUniform<number>;
  uGlow: IUniform<number>;
  uDim: IUniform<number>;
  uMoveA: IUniform<Matrix4>;
  uMoveB: IUniform<Matrix4>;
  uLets: IUniform<Vector2>;
  uTakes: IUniform<Vector2>;
}

export const pieceUniforms = (): PieceUniforms => ({
  uFade: { value: 1 },
  uReveal: { value: 1 },
  uCut: { value: new Vector4(1, 0, 0, 0) },
  uCutOn: { value: 0 },
  uGlow: { value: 0 },
  uDim: { value: 0 },
  uMoveA: { value: new Matrix4() },
  uMoveB: { value: new Matrix4() },
  uLets: { value: new Vector2(1, 2) },
  uTakes: { value: new Vector2(1, 2) },
});

/** Shared by everything on the stage. */
export const stageUniforms = {
  uFrame: { value: 0 },
  uLightSum: { value: 1 },
  uFloorSum: { value: 1 },
  uAmbient: { value: new Color(0.16, 0.17, 0.18) },
  uFloorLight: { value: new Color(0.1, 0.1, 0.1) },
  uBgIn: { value: new Color(1, 1, 1) },
  uBgOut: { value: new Color(1, 1, 1) },
  uBgAt: { value: new Vector4(0.5, 0.55, 1, 1) },
  uBgSize: { value: new Vector2(1, 1) },
  uBlurPx: { value: 6 },
  uAccent: { value: new Color('#ff7a1a') },
};

const VERT_DECL = /* glsl */ `
varying vec3 vObj; varying vec3 vObjN; varying vec3 vW; varying float vU;
uniform mat4 uMoveA; uniform mat4 uMoveB; uniform vec2 uLets; uniform vec2 uTakes;
`;
const VERT_BODY = /* glsl */ `
vObj = position; vObjN = normal; vU = uv.x;
#ifdef CABLE
{
  float wa = 1.0 - smoothstep(uLets.x, uLets.y, uv.x), wb = smoothstep(uTakes.x, uTakes.y, uv.x);
  vec3 p = transformed;
  transformed += ((uMoveA * vec4(p, 1.0)).xyz - p) * wa + ((uMoveB * vec4(p, 1.0)).xyz - p) * wb;
}
#endif
vW = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;
const FRAG_DECL = /* glsl */ `
varying vec3 vObj; varying vec3 vObjN; varying vec3 vW; varying float vU;
uniform float uFade, uReveal, uCutOn, uGlow, uDim, uFrame; uniform vec4 uCut;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;
const FRAG_CLIP = /* glsl */ `
if (uFade < 0.999 && uFade <= ign(gl_FragCoord.xy + 5.588238 * uFrame)) discard;
#ifdef CABLE
if (vU > uReveal) discard;
#endif
if (uCutOn > 0.5 && dot(vW, uCut.xyz) > uCut.w) discard;
#ifdef THIN
// clear plastic lets part of the light through
if (ign(gl_FragCoord.xy + 5.588238 * uFrame) < THIN) discard;
#endif
`;

const LIGHT_DECL = /* glsl */ `
uniform float uLightSum, uFloorSum, uBlurPx; uniform vec3 uAmbient, uFloorLight, uAccent, uBgIn, uBgOut; uniform vec4 uBgAt; uniform vec2 uBgSize;
uniform mat3 normalMatrix;
float gLit = 0.0;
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
  gLit += dot(l.color, vec3(0.3333));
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
  float along = dot(vObj, side) * 0.06;
  float band = noise1(f * 0.9 + along) * near_ + noise1(f * 0.21 + along * 2.0 + 31.0) * 0.9 * (1.0 - smoothstep(0.4, 1.6, wf * 0.21)) + noise1(f * 0.045 + along + 7.0) * 0.8;
  float g = dot(vObj, side * vec3(1.0, 1.0, -1.0) * 0.7071) / PRINT_RASTER;
  if (abs(PRINT_UP.z) > 0.5) g = (vObj.x - vObj.y) * 0.7071 / PRINT_RASTER;
  float wg = fwidth(g), nearg = 1.0 - smoothstep(0.25, 0.8, wg);
  float rband = noise1(g * 0.8) * nearg + noise1(g * 0.17 + 3.0) * 0.8 * (1.0 - smoothstep(0.4, 1.6, wg * 0.17));
  vec3 tilt = PRINT_UP * (sin((fract(f) - 0.5) * 3.14159) * 0.34 * near_ + (band - 1.2) * 0.10) * (1.0 - flat_)
            + normalize(vec3(1.0, -1.0, 0.0)) * (sin((fract(g) - 0.5) * 3.14159) * 0.10 * nearg + (rband - 0.7) * 0.05) * flat_ * step(0.5, abs(PRINT_UP.z));
  normal = normalize(normal + normalMatrix * tilt);
  float tone = mix((band - 1.2) * 0.075, (rband - 0.7) * 0.09, flat_);
  diffuseColor.rgb *= 1.0 + tone;
  gTone = tone;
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
float open_ = clamp(gLit / uLightSum, 0.0, 1.0);
float occ = smoothstep(0.0, 0.62, open_);
{
  vec3 wn = normalize((vec4(geometryNormal, 0.0) * viewMatrix).xyz);
  iblIrradiance = mix(uFloorLight, uAmbient, wn.z * 0.5 + 0.5) * PI * mix(0.45, 1.0, occ);
  radiance *= mix(0.16, 1.18, occ);
  #ifdef USE_CLEARCOAT
    clearcoatRadiance *= mix(0.12, 1.0, occ);
  #endif
}
`;

/** Clear, tinted plastic: what lies behind shows through, blurred by the layers. */
const SEE_THROUGH = /* glsl */ `
#ifdef USE_TRANSMISSION
{
  vec3 nn = normalize(normal);
  float facing = saturate(dot(nn, normalize(vViewPosition)));
  vec2 uvS = gl_FragCoord.xy / transmissionSamplerSize + nn.xy * vec2(1.0, transmissionSamplerSize.x / transmissionSamplerSize.y) * 0.010;
  vec3 back = textureBicubic(transmissionSamplerMap, uvS, log2(max(1.0, uBlurPx))).rgb;
  back = mix(back, sqrt(max(back, 0.0)), 0.42);       // the plastic itself scatters light into the box
  float path = 1.0 / max(0.25, facing);
  vec3 through = back * pow(SHELL_TINT, vec3(path * (1.0 + gTone * 2.0)));
  totalDiffuse = mix(totalDiffuse, through, transmission * mix(0.55, 1.0, facing) * (1.0 + gTone));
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
 * Three's shadow lookup takes five samples, enough for the many averaged frames
 * of a still picture. A wide radius, used while things move, gets twenty, each
 * compared at the depth of the surface under that sample so that a tilted
 * surface does not shade itself.
 */
const SOFT_SHADOW = /* glsl */ `
  if (frustumTest && shadowRadius > 4.0) {
    float radius = shadowRadius / shadowMapSize.x;
    float phi = interleavedGradientNoise(gl_FragCoord.xy) * PI2;
    shadow = 0.0;
    for (int i = 0; i < 20; i++) {
      vec2 o = vogelDiskSample(i, 20, phi) * radius;
      shadow += texture(shadowMap, vec3(shadowCoord.xy + o, shadowCoord.z + clamp(dot(slope, o), -0.02, 0.02)));
    }
    shadow *= 0.05;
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
    s.vertexShader = defines + s.vertexShader.replace('#include <common>', `#include <common>\n${VERT_DECL}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERT_BODY}`);
    let f = defines + s.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_DECL}`).replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${FRAG_CLIP}`);
    f = f.replace('#include <shadowmap_pars_fragment>', SHADOWS);
    if (f.includes('#include <lights_fragment_begin>')) {
      f = f
        .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${LIGHT_DECL}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\nfloat gTone = 0.0;\n${SURFACE}`)
        .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>\n${AFTER_LIGHTS}`)
        .replace('#include <transmission_fragment>', SEE_THROUGH)
        .replace(
          '#include <opaque_fragment>',
          o.floor
            ? `float open2 = dot(reflectedLight.directDiffuse, vec3(0.3333)) * PI / uFloorSum;
               float far_ = smoothstep(FLOOR_IN, FLOOR_OUT, length(vObj.xy));
               outgoingLight = stageBg() * mix(mix(0.10, 1.0, pow(clamp(open2, 0.0, 1.0), 2.6)), 1.0, far_);
               #include <opaque_fragment>`
            : `if (uCutOn > 0.5 && !gl_FrontFacing) {
                 // sections are hatched, as on a drawing
                 vec3 e = vec3(1.0) - abs(uCut.xyz); float q = dot(vW, e * vec3(1.0, 1.0, 1.0)) / 2.6;
                 float line_ = smoothstep(0.30, 0.30 + fwidth(q), abs(fract(q) - 0.5)) * (1.0 - smoothstep(0.3, 0.9, fwidth(q)));
                 outgoingLight = CUT_COLOUR * mix(0.6, 1.0, occ) * (1.0 - 0.10 * line_);
               }
               outgoingLight = mix(outgoingLight, outgoingLight * 0.55 + stageBg() * 0.2, uDim);
               outgoingLight += uAccent * uGlow * (0.10 + 0.9 * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.0));
               #include <opaque_fragment>`
        );
    }
    s.fragmentShader = f;
  };
}


export class Look {
  private textures = new Map<string, Texture>();
  private loader: TextureLoader;
  private waiting: Promise<void>[] = [];

  constructor(private readonly folder: string, private readonly anisotropy: number, private readonly seeThrough = true) {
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

  material(name: string, u: PieceUniforms, cable: boolean, canCut: boolean): MeshPhysicalMaterial {
    const s: Spec = SPECS[name] ?? { colour: '#ff00ff', rough: 0.5 };
    const m = new MeshPhysicalMaterial();
    m.name = name;
    const defines: Record<string, string> = {};
    const tuned: NonNullable<PatchOptions['tuned']> = { SOFT: 0 };
    if (cable) defines.CABLE = '1';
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
        m.color = new Color(arm ? '#79b2ea' : '#6fa9e2');
        m.transmission = this.seeThrough ? (arm ? 0.36 : 0.56) : 0;
        m.roughness = 0.27;
        m.specularIntensity = 0.9;
        tuned.SHELL_TINT = new Color(arm ? '#b9d6f0' : '#b7d3ea');
        tuned.SOFT = 0.35;
        tuned.CUT_COLOUR = new Color('#7db6ee');
      } else {
        m.color = new Color('#cbe000');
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

  shadow(u: PieceUniforms, cable: boolean, thin: number): MeshDepthMaterial {
    const m = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
    patch(m, u, 'rig-shadow', { defines: { ...(cable ? { CABLE: '1' } : {}), ...(thin ? { THIN: thin.toFixed(2) } : {}) } });
    return m;
  }

  /** The bench top: the backdrop itself, darkened where less light arrives. */
  floor(u: PieceUniforms, inner: number, outer: number): MeshPhysicalMaterial {
    const m = new MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, specularIntensity: 0 });
    patch(m, u, 'floor', { floor: true, defines: { FLOOR_IN: inner.toFixed(1), FLOOR_OUT: outer.toFixed(1) } });
    return m;
  }

  dispose(): void {
    for (const t of this.textures.values()) t.dispose();
  }
}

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
        gl_FragColor = vec4(mix(uBgIn, uBgOut, smoothstep(0.0, 1.0, length(q))), 1.0);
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
export const screenVertex = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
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

export const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
