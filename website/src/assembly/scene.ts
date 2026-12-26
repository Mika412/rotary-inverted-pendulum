/**
 * The 3D stage: one workbench, one lamp, one camera.
 *
 * `build.ts` says where every part is at every moment, `cables.ts` how the wires
 * hang, `look.ts` what things are made of. This file moves time forwards or
 * backwards, owns the camera and the pointer, and draws. The two shadow pictures
 * are drawn again only when something has moved. Once all is still, slightly
 * shifted frames are averaged into a clean picture and drawing stops, so an idle
 * page costs nothing.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DataTexture,
  DirectionalLight,
  FloatType,
  HalfFloatType,
  InstancedMesh,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  Object3D,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RGBAFormat,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type Material,
  type ShaderMaterial,
} from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeBuild, type Build, type Joint, type WireFile } from './build.ts';
import { Cables } from './cables.ts';
import { averageMaterial, backdrop, backdropLight, finalMaterial, heightMaterial, Look, pieceUniforms, stageUniforms, studio, wood, WOOD_MM, type PieceUniforms } from './look.ts';
import { PART_OF } from './parts.ts';
import { STEPS } from './steps.ts';
import { ease, v3, type View } from './timeline.ts';
import { Toy } from './toy.ts';
import type { Driver, Label } from './types.ts';

export interface StageOptions {
  /** Site base path, with a trailing slash. */
  base: string;
  driver: Driver;
  theme: 'light' | 'dark';
  reducedMotion: boolean;
  /** After every drawn frame: labels must be moved to `project()`. */
  onFrame(): void;
  /** A part key from parts.ts and where it was tapped (CSS px in the canvas), or null for a tap on nothing. */
  onPick(part: string | null, x: number, y: number): void;
  /** 0 to 1 while the model loads. */
  onProgress(done: number): void;
}

interface Piece { id: string; node: Object3D; home: Matrix4; u: PieceUniforms }
interface Skin { mesh: Mesh; full: Material; height: Material }

const RAD = Math.PI / 180;
const FOV = 24;
const SHELL = ['base', 'lid', 'arm'];
const FEET = ['foot-1', 'foot-2', 'foot-3', 'foot-4'];
const SAMPLES = { high: 40, low: 24, plain: 1 };
const LAMP = new Vector3(-0.42, -0.46, 0.86).normalize();

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
/** Low-discrepancy sequence, so that few samples already cover the lamp evenly. */
const halton = (i: number, base: number) => {
  let f = 1, r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) { f /= base; r += f * (n % base); }
  return r;
};
/** From one view to another: over the short side, pulling back a little when they are far apart. */
function between(a: View, b: View, k: number): View {
  if (k >= 1) return b;
  let turn = (b.yaw - a.yaw) % 360;
  if (turn > 180) turn -= 360;
  if (turn < -180) turn += 360;
  const far = Math.min(1, Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) / 260 + Math.abs(turn) / 300);
  return {
    yaw: a.yaw + turn * k, pitch: mix(a.pitch, b.pitch, k),
    at: [mix(a.at[0], b.at[0], k), mix(a.at[1], b.at[1], k), mix(a.at[2], b.at[2], k)],
    size: Math.exp(mix(Math.log(a.size), Math.log(b.size), k)) * (1 + 0.3 * far * Math.sin(Math.PI * k)),
  };
}

export class Stage {
  private readonly canvas: HTMLCanvasElement;
  private readonly opts: StageOptions;
  private readonly gl: WebGLRenderer;
  private readonly world = new Scene();
  private readonly cam = new PerspectiveCamera(FOV, 1, 20, 5000);
  private readonly look: Look;
  private readonly pieces = new Map<string, Piece>();
  private readonly skins: Skin[] = [];
  private readonly strands = new Map<string, { u: PieceUniforms; mesh: Mesh }[]>();
  private readonly lamp = new DirectionalLight(0xffffff, 1);
  private readonly back = backdrop();
  private readonly bench: Mesh;
  private readonly low: boolean;
  private readonly plain: boolean;

  private build!: Build;
  private file!: WireFile;
  private cables!: Cables;
  private rest: Record<string, Record<string, number[]>> = {};
  private table!: DataTexture;
  private beads!: { domes: InstancedMesh; bars: InstancedMesh; list: Joint[] };

  private driver: Driver;
  private theme: 'light' | 'dark';
  private step = 0;
  private time = 0;
  /** `to` and `rate` ask the timeline each time, because the other driver has another one. */
  private play: { to(): number; rate(): number; done(): void; back: boolean } | null = null;
  /** Seconds that wires still get to come to rest. */
  private settling = 0;
  private toy: Toy | null = null;
  /** How far the arm and the pendulum are turned by it, and their way back when it is over. */
  private turned = { arm: 0, swing: 0 };
  private fold: { arm: number; swing: number; t: number } | null = null;
  private view: View = { yaw: 0, pitch: 40, at: [0, 0, 0], size: 100 };
  /** The camera was turned by hand and stays where it is until the next step. */
  private own = false;
  private join: { from: View; t: number; time: number } | null = null;
  private inset = { top: 0, right: 0, bottom: 0, left: 0 };
  private inside = false;
  private lit: ReadonlySet<string> | null = null;

  private raf = 0;
  private last = 0;
  private still = 0;
  private stirred = true;
  private lampAt = '';
  private skyAt = '';
  private ready = false;
  private gone = false;
  private seen = true;
  private readonly watch: IntersectionObserver;
  private beat = 16;
  private late = 0;
  /** Pixels while moving, as a share of those at rest. */
  private scale = 0.8;
  private room?: WebGLRenderTarget;
  private planks?: WebGLRenderTarget;
  private moving!: WebGLRenderTarget;
  private frame!: WebGLRenderTarget;
  private hint!: WebGLRenderTarget;
  private sum!: [WebGLRenderTarget, WebGLRenderTarget];
  private readonly sky: WebGLRenderTarget;
  private readonly skyCam = new OrthographicCamera(-1, 1, 1, -1, 1, 900);
  private readonly quad: Mesh;
  private readonly quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly final: ShaderMaterial = finalMaterial();
  private readonly average: ShaderMaterial = averageMaterial();
  private readonly resizer: ResizeObserver;
  private readonly abort = new AbortController();

  constructor(canvas: HTMLCanvasElement, opts: StageOptions) {
    this.canvas = canvas;
    this.opts = opts;
    this.driver = opts.driver;
    this.theme = opts.theme;
    this.low = matchMedia('(pointer: coarse)').matches || (navigator.hardwareConcurrency ?? 8) <= 4;

    const gl = (this.gl = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' }));
    gl.setPixelRatio(1);
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = PCFShadowMap;
    gl.shadowMap.autoUpdate = false;
    gl.info.autoReset = false;
    // No graphics card, as in a virtual machine or a test run: keep the guide usable at a small size.
    const info = gl.getContext().getExtension('WEBGL_debug_renderer_info');
    this.plain = Boolean(info) && /swiftshader|llvmpipe|softpipe|basic render/i.test(String(gl.getContext().getParameter(info!.UNMASKED_RENDERER_WEBGL)));

    this.look = new Look(`${opts.base}assembly/`, this.low ? 4 : 8);
    this.world.add(this.back);
    this.bench = new Mesh(new PlaneGeometry(2 * stageUniforms.uFar.value + 200, 2 * stageUniforms.uFar.value + 200));
    this.bench.receiveShadow = true;
    this.world.add(this.bench);

    const l = this.lamp;
    l.castShadow = true;
    l.shadow.mapSize.setScalar(this.plain ? 512 : this.low ? 1024 : 2048);
    l.shadow.bias = -0.0006;
    l.shadow.normalBias = 0.1;
    this.world.add(l, l.target);

    const linear = gl.extensions.has('EXT_color_buffer_float') && gl.extensions.has('OES_texture_float_linear') && gl.extensions.has('EXT_float_blend');
    const n = this.plain ? 256 : this.low ? 512 : 1024;
    this.sky = new WebGLRenderTarget(n, n, { type: linear ? FloatType : HalfFloatType, format: RGBAFormat, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
    stageUniforms.uSky.value = this.sky.texture;

    this.quad = new Mesh(new PlaneGeometry(2, 2), this.final);
    this.quad.frustumCulled = false;
    this.setTheme(opts.theme);
    this.pointer();
    this.resize();
    this.resizer = new ResizeObserver(() => { this.resize(); this.wake(); });
    this.resizer.observe(canvas);
    this.watch = new IntersectionObserver((e) => { this.seen = e[e.length - 1].isIntersecting; if (this.seen) this.wake(); });
    this.watch.observe(canvas);
  }

  async load(): Promise<void> {
    const { base } = this.opts;
    const draco = new DRACOLoader().setDecoderPath(`${base}draco/`);
    const loader = new GLTFLoader().setDRACOLoader(draco);
    const json = async <T,>(name: string): Promise<T> => {
      const r = await fetch(`${base}assembly/${name}.json`);
      if (!r.ok) throw new Error(`assembly: ${name}.json did not load`);
      return r.json() as Promise<T>;
    };
    const [gltf, file, rest] = await Promise.all([
      loader.loadAsync(`${base}assembly/rig.glb`, (e) => this.opts.onProgress(0.85 * Math.min(1, e.loaded / (e.total || 1.4e6)))),
      json<WireFile>('wires'),
      json<Record<string, Record<string, number[]>>>('rest'),
    ]);
    draco.dispose();
    this.file = file;
    this.rest = rest;
    this.build = makeBuild(file, this.driver);
    this.cables = new Cables(this.build, file);

    const scale = new Matrix4().makeScale(1000, 1000, 1000);
    for (const node of [...gltf.scene.children]) {
      node.updateMatrix();
      this.add(node.name, node, scale.clone().multiply(node.matrix));
    }
    const stick = new Mesh(new CylinderGeometry(0.45, 0.45, 62, 10).rotateX(Math.PI / 2).translate(0, 0, 31));
    stick.material = this.named('solder');
    this.add('feed', stick, new Matrix4());
    this.wires();
    this.solder();
    this.floor();
    const uv = this.bench.geometry.getAttribute('uv'), p = this.bench.geometry.getAttribute('position');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / WOOD_MM + 0.37, p.getY(i) / (WOOD_MM / 2) + 0.21);
    this.opts.onProgress(0.92);
    await this.look.ready();
    this.light();
    this.jump(this.build.time.spans[0].t1, STEPS[0].id);
    this.place();
    this.shade(-1);
    this.gl.setRenderTarget(this.moving);                   // programs differ between a target and the screen
    await this.gl.compileAsync(this.world, this.cam);
    this.opts.onProgress(1);
    this.ready = true;
    this.wake();
  }

  /** The bench top is painted on the graphics card, so it is lost with the context. */
  private floor(): void {
    this.planks?.dispose();
    if (this.planks) (this.bench.material as Material).dispose();
    this.planks = wood(this.gl, !this.low);
    this.bench.material = this.look.bench(pieceUniforms(), this.planks.texture);
  }

  /** A bare material that only carries the name of the real one. */
  private named(name: string): Material {
    const m = new Mesh().material as Material;
    m.name = name;
    return m;
  }

  private add(id: string, node: Object3D, home: Matrix4): void {
    const u = pieceUniforms(), cut = [...SHELL, ...FEET, 'bearing', 'pendulum'].includes(id), depth = this.look.shadow(u, false), height = heightMaterial(u, false);
    node.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const old = m.material as Material;
      m.material = this.look.material(old.name, u, false, cut);
      old.dispose();
      m.castShadow = m.material.name !== 'sleeve_clear';
      m.receiveShadow = true;
      m.customDepthMaterial = depth;
      m.userData.piece = id;
      if (m.castShadow) this.skins.push({ mesh: m, full: m.material, height });
      else m.userData.clear = true;
    });
    node.matrixAutoUpdate = false;
    this.world.add(node);
    this.pieces.set(id, { id, node, home, u });
  }

  /** Every wire is the same tube, bent on the graphics card along its row in a table of centre lines. */
  private wires(): void {
    const list = this.cables.strands, width = Math.max(...list.map((s) => s.n));
    this.table = new DataTexture(new Float32Array(4 * width * list.length * 2), width, list.length * 2, RGBAFormat, FloatType);
    this.table.minFilter = this.table.magFilter = NearestFilter;
    stageUniforms.uTube.value = this.table;
    const tubes = new Map<string, BufferGeometry>();
    const tube = (n: number, k: number) => {
      const had = tubes.get(`${n},${k}`);
      if (had) return had;
      const p = new Float32Array(3 * (n + 2) * (k + 1)), index: number[] = [];
      for (let i = 0; i < n + 2; i++) for (let j = 0; j <= k; j++) p.set([i, Math.cos((2 * Math.PI * j) / k), Math.sin((2 * Math.PI * j) / k)], 3 * (i * (k + 1) + j));
      for (let i = 0; i < n + 1; i++) for (let j = 0; j < k; j++) { const a = i * (k + 1) + j, b = a + k + 1; index.push(a, a + 1, b, b, a + 1, b + 1); }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(p, 3));
      g.setAttribute('normal', new BufferAttribute(p, 3));
      g.setIndex(index);
      tubes.set(`${n},${k}`, g);
      return g;
    };
    list.forEach((s, row) => {
      const u = pieceUniforms(), thick = s.at[3] > 0.9;
      u.uRow.value.set(row, s.n, s.ends[0], s.ends[1]);
      const mesh = new Mesh(tube(s.n, this.low ? 8 : thick ? 18 : 12), this.look.material(s.cover, u, true));
      mesh.customDepthMaterial = this.look.shadow(u, true);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.userData.piece = s.id;
      this.world.add(mesh);
      this.skins.push({ mesh, full: mesh.material as Material, height: heightMaterial(u, true) });
      const of = this.strands.get(s.id) ?? [];
      of.push({ u, mesh });
      this.strands.set(s.id, of);
    });
  }

  /** Solder joints: domes over the holes, bars between them. They grow as the iron reaches them. */
  private solder(): void {
    if (this.beads) for (const m of [this.beads.domes, this.beads.bars]) { this.world.remove(m); m.geometry.dispose(); (m.material as Material).dispose(); m.dispose(); }
    const list = this.build.joints;
    const dome = new LatheGeometry([[1, 0], [0.95, 0.14], [0.76, 0.45], [0.54, 0.78], [0.3, 0.97], [0, 1.02]].map(([r, h]) => new Vector2(r, h)), 14).rotateX(Math.PI / 2);
    const bar = new CylinderGeometry(1, 1, 1, 12, 1).rotateX(Math.PI / 2);
    const make = (g: BufferGeometry, n: number) => {
      const m = new InstancedMesh(g, this.look.material('solder', pieceUniforms()), Math.max(1, n));
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
      m.userData.piece = 'solder-side';
      this.world.add(m);
      return m;
    };
    this.beads = { domes: make(dome, list.filter((j) => !j.to).length), bars: make(bar, list.filter((j) => j.to).length), list };
  }

  /** Until then the box is empty and its walls have nothing to show. */
  private get boxed(): number { return this.build.time.spans.find((x) => x.id === 'board-in')!.t0; }

  // --- time --------------------------------------------------------------------

  private span = (i: number) => this.build.time.spans.find((s) => s.id === STEPS[i].id)!;

  /** Everything at rest at a moment, without playing up to it. */
  private jump(t: number, id: string): void {
    this.time = t;
    this.cables.reset(t, this.rest[id]);
    this.settling = 0.3;
    this.stirred = true;
    this.view = this.track(t);
    this.own = false;
    this.join = null;
  }

  /** Where the camera is meant to be at a moment. */
  private track(t: number): View {
    const all = this.build.time.shots;
    let v = all[0].view;
    for (let i = 1; i < all.length && all[i].t <= t; i++) {
      const s = all[i], next = all[i + 1], from = v;
      v = between(from, s.view, ease(s.time > 0 ? Math.min(next ? Math.max(next.t, s.t) : Infinity, t) - s.t > 0 ? (Math.min(next?.t ?? Infinity, t) - s.t) / s.time : 0 : 1));
    }
    return v;
  }

  /** Play or jump to a step. Resolves when it is finished, or when another call overtakes it. */
  go(index: number, o: { animate: boolean }): Promise<void> {
    const from = this.step, to = Math.max(0, Math.min(STEPS.length - 1, index)), end = this.span(to).t1;
    this.play?.done();
    this.stop();
    this.step = to;
    if (!o.animate || this.opts.reducedMotion) {
      this.unfold();
      this.jump(end, STEPS[to].id);
      this.begin();
      this.wake();
      return new Promise((done) => requestAnimationFrame(() => done()));
    }
    const back = end < this.time, start = this.span(to).t0, far = Math.abs(end - this.time);
    // Forwards a step plays as it is done by hand. Backwards, and over several steps at once, time runs fast.
    const quick = far / Math.min(2.6, 0.7 + far / 22);
    const next = to === from + 1 || to === from, leap = back || !next || this.time < start - 0.05;
    if (leap) this.cables.leadTo(null);
    const rate = () => (back ? -quick : next ? (this.time < this.span(to).t0 - 0.05 ? 9 : this.cables.led ? 0 : 1) : Math.max(quick, 1));
    return this.run(() => this.span(to).t1, rate, back, leap ? STEPS[to].id : undefined);
  }

  /** Play the current step again from its start. */
  replay(): Promise<void> {
    const at = this.step, s = this.span(at), end = () => this.span(at).t1, before = () => (at > 0 ? this.span(at - 1).t1 : 0);
    this.play?.done();
    this.stop();
    if (this.opts.reducedMotion) { this.unfold(); this.jump(s.t1, s.id); this.begin(); this.wake(); return Promise.resolve(); }
    if (s.t1 - s.t0 < 0.01) return this.run(end, () => 9, false);
    const quick = Math.max(2, (s.t1 - before()) / 0.9), turn = ++this.replays;
    this.cables.leadTo(null);
    return this.run(before, () => -quick, true, at > 0 ? STEPS[at - 1].id : undefined, false).then(() => {
      if (turn !== this.replays || this.play || this.step !== at || this.gone) return;
      return this.run(end, () => (this.cables.led ? 0 : 1), false);
    });
  }

  private replays = 0;

  /** `rest`: the step whose stored wires it ends in, where they cannot find the way by themselves. */
  private run(to: () => number, rate: () => number, back: boolean, rest?: string, last = true): Promise<void> {
    if (this.own || this.join) this.join = { from: this.view, t: 0, time: 0.9 };
    this.own = false;
    return new Promise((done) => {
      this.play = {
        to, rate, back,
        done: () => {
          this.play = null;
          this.settling = 1.4;
          if (rest && this.time === to()) this.cables.leadTo(this.rest[rest]);
          if (last) this.begin();
          done();
        },
      };
      this.wake();
    });
  }

  /** The finished machine moves in some steps. */
  private begin(): void {
    const kind = STEPS[this.step].play;
    this.toy = kind && !this.opts.reducedMotion ? new Toy(kind) : null;
  }
  /** Put an end to that. The arm and the pendulum go back the way a hand would bring them. */
  private stop(): void {
    this.toy = null;
    this.stirred = true;
    const { arm, swing } = this.turned;
    if (!this.fold && (arm || swing)) this.fold = { arm, swing: Math.atan2(Math.sin(swing), Math.cos(swing)), t: 0 };
  }
  private unfold(): void {
    this.fold = null;
    this.pose(0, 0);
  }
  private pose(arm: number, swing: number): void {
    this.turned = { arm, swing };
    const x = this.build.time.extra;
    x.clear();
    if (!arm && !swing) return;
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), swing), c = new Vector3(0, 0, 89);
    x.set('motor-shaft', { p: new Vector3(), q: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), arm) });
    x.set('pendulum', { q, p: c.clone().sub(c.clone().applyQuaternion(q)) });
  }

  /** Time goes on by dt seconds. True while anything moves. */
  private advance(dt: number): boolean {
    let moving = false;
    const p = this.play;
    if (p) {
      moving = true;
      const by = p.rate() * dt;
      const to = p.to();
      this.time = p.back ? Math.max(to, this.time + by) : Math.min(to, this.time + by);
      if (this.time === to) p.done();
    }
    const f = this.fold;
    if (f) {
      f.t += dt / 0.8;
      const k = 1 - ease(f.t);
      if (f.t >= 1) this.unfold();
      else this.pose(f.arm * k, f.swing * k);
      moving = true;
    } else if (this.toy) {
      if (!this.toy.done) {
        this.toy.step(dt);
        this.pose(this.toy.arm, this.toy.swing);
        moving = true;
        this.settling = 0.8;
      } else if (!this.toy.holds) this.toy = null;
    }
    if (this.cables.led) moving = true;
    if (this.settling > -3) {                                 // a wire that still swings gets a little longer
      this.settling -= dt;
      moving = moving || this.cables.speed > 4;
    }
    if (moving || this.stirred) {
      this.cables.step(this.time, Math.max(1 / 240, dt));
      this.stirred = true;
    }
    return moving;
  }

  /** Bring the camera back to the step's own view. */
  resetView(): void {
    this.join = { from: this.view, t: 0, time: 0.8 };
    this.own = false;
    this.wake();
  }

  setDriver(d: Driver): void {
    if (d === this.driver) return;
    this.driver = d;
    if (!this.build) return;
    const old = this.build.time.spans.find((s) => this.time <= s.t1 + 1e-6)!, k = old.t1 > old.t0 ? (this.time - old.t0) / (old.t1 - old.t0) : 1;
    this.build = makeBuild(this.file, d);
    this.cables.setBuild(this.build);
    this.pose(this.turned.arm, this.turned.swing);
    const now = this.build.time.spans.find((s) => s.id === old.id)!;
    this.time = now.t0 + k * (now.t1 - now.t0);
    this.solder();
    this.stirred = true;
    this.settling = 0.3;
    this.wake();
  }

  setTheme(t: 'light' | 'dark'): void {
    const changed = t !== this.theme;
    this.theme = t;
    const e = this.exposure();
    this.final.uniforms.exposure.value = e;
    stageUniforms.uBgIn.value.copy(backdropLight(t === 'dark' ? '#4a525c' : '#fbfcfd', e));
    stageUniforms.uBgOut.value.copy(backdropLight(t === 'dark' ? '#1c2026' : '#dce2e8', e));
    const k = t === 'dark' ? 0.36 : 0.62;
    stageUniforms.uAmbient.value.set('#eef4ff').multiplyScalar(k);
    stageUniforms.uFloorLight.value.set('#d9b184').multiplyScalar(k * 0.62);
    this.lamp.color.set('#fff1e0');
    this.lamp.intensity = Math.PI * (t === 'dark' ? 0.86 : 0.98);
    if (changed && this.ready) this.light();
    this.wake();
  }
  /** Reflections. Also after a lost context, which takes the drawn picture of the studio with it. */
  private light(): void {
    this.room?.dispose();
    this.room = studio(this.gl, this.theme === 'dark');
    this.world.environment = this.room.texture;
  }
  private exposure = () => (this.theme === 'dark' ? 0.9 : 1);

  /** Slice the box open to look inside. */
  setInside(on: boolean): void {
    this.inside = on;
    this.stirred = true;
    this.wake();
  }

  /** Edges of the canvas covered by the page, CSS px. The model is centred in what is left. */
  setInset(i: { top: number; right: number; bottom: number; left: number }): void {
    this.inset = { ...i };
    this.wake();
  }

  /** Light up model pieces (a WireRow's `parts`), or null to clear. */
  highlight(pieces: readonly string[] | null): void {
    this.lit = pieces && pieces.length ? new Set(pieces) : null;
    this.wake();
  }

  /** Where a label's point is on the canvas now, CSS px. */
  project(l: Pick<Label, 'at' | 'on'>): { x: number; y: number; visible: boolean } {
    const o = this.cables.pose(l.on ?? 'base', this.time), p = v3(l.at).applyQuaternion(o.q).add(o.p).project(this.cam);
    return { x: ((p.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - p.y) / 2) * this.canvas.clientHeight, visible: p.z < 1 };
  }

  // --- placing -------------------------------------------------------------------

  /** Parts, wires and solder to where they are now. */
  private place(): void {
    const t = this.time, T = this.build.time, M = new Matrix4(), one = new Vector3(1, 1, 1);
    for (const p of this.pieces.values()) {
      const o = this.cables.pose(p.id, t);
      p.node.matrix.compose(o.p, o.q, one).multiply(p.home);
      p.node.matrixWorldNeedsUpdate = true;
      if (p.id.startsWith('driver-') && !p.id.startsWith('driver-socket')) p.node.visible = p.id.endsWith(this.driver);
    }
    this.cables.draw(t);
    const w = this.table.image.width, d = this.table.image.data as Float32Array;
    this.cables.strands.forEach((s, i) => { d.set(s.at, 4 * w * 2 * i); d.set(s.side, 4 * w * (2 * i + 1)); });
    this.table.needsUpdate = true;

    let a = 0, b = 0;
    const p = new Vector3(), q = new Quaternion(), size = new Vector3(), n = new Vector3(), z = new Vector3(0, 0, 1), e = new Vector3();
    for (const j of this.beads.list) {
      const o = this.cables.pose(j.on, t), k = T.value(j.id, t), up = n.set(...j.dir).applyQuaternion(o.q);
      p.set(...j.at).applyQuaternion(o.q).add(o.p);
      if (j.to) {
        e.set(...j.to).applyQuaternion(o.q).add(o.p).sub(p);
        const l = e.length();
        p.addScaledVector(e, 0.5).addScaledVector(up, 0.05);
        q.setFromUnitVectors(z, e.normalize());
        size.set(j.r, j.r, l).multiplyScalar(k > 0 ? 1 : 0);
        size.x *= k; size.y *= k;
        this.beads.bars.setMatrixAt(b++, M.compose(p, q, size));
      } else {
        q.setFromUnitVectors(z, up);
        const s = Math.sqrt(k);
        this.beads.domes.setMatrixAt(a++, M.compose(p, q, size.set(j.r * s, j.r * s, j.h * k)));
      }
    }
    this.beads.domes.instanceMatrix.needsUpdate = this.beads.bars.instanceMatrix.needsUpdate = true;
    this.cut();
    this.world.updateMatrixWorld();
  }

  private cut(): void {
    for (const p of this.pieces.values()) p.u.uCutOn.value = 0;
    if (!this.inside) return;
    // the box opens towards the camera
    const x = Math.sin(this.view.yaw * RAD), y = -Math.cos(this.view.yaw * RAD);
    const n = Math.abs(x) > Math.abs(y) ? new Vector3(Math.sign(x), 0, 0) : new Vector3(0, Math.sign(y), 0), at = n.x || n.y > 0 ? 24 : 8;
    for (const id of ['base', 'lid', ...FEET]) {
      const p = this.pieces.get(id)!, o = this.cables.pose(id, this.time), m = n.clone().applyQuaternion(o.q);
      p.u.uCutOn.value = 1;
      p.u.uCut.value.set(m.x, m.y, m.z, at + m.dot(o.p));
    }
  }

  private camera(jx: number, jy: number): void {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1, i = this.inset, v = this.view;
    const aw = Math.max(80, w - i.left - i.right), ah = Math.max(80, h - i.top - i.bottom);
    const d = v.size / (Math.tan((FOV * RAD) / 2) * Math.min(ah, aw * 0.8) / h);
    const yaw = v.yaw * RAD, pitch = v.pitch * RAD, c = this.cam;
    c.aspect = w / h;
    c.near = Math.max(5, d - 700);
    c.far = d + 2400;
    c.position.set(v.at[0] + d * Math.sin(yaw) * Math.cos(pitch), v.at[1] - d * Math.cos(yaw) * Math.cos(pitch), v.at[2] + d * Math.sin(pitch));
    c.up.set(0, 0, 1);
    if (Math.abs(v.pitch) > 88) c.up.set(-Math.sin(yaw), Math.cos(yaw), 0);
    c.lookAt(...v.at);
    const ox = (i.left - i.right) / 2, oy = (i.top - i.bottom) / 2;
    c.setViewOffset(w, h, -ox + jx, -oy + jy, w, h);
    c.updateMatrixWorld();
    stageUniforms.uBgAt.value.set(0.5 + ox / w, 0.52 - oy / h, 1.05 * (aw / h), 0.95 * (ah / h));
  }

  // --- light -----------------------------------------------------------------------

  /** The two shadow pictures. `n < 0`: the lamp at its middle, else the n-th point of its glass. */
  private shade(n: number): void {
    const v = this.view, l = this.lamp;
    // Their windows follow the camera in jumps, so that turning it draws nothing new.
    const reach = 60 * 1.3 ** Math.ceil(Math.log(Math.max(1, (v.size * 1.75) / 60)) / Math.log(1.3)), grid = reach / 5;
    const at = v.at.map((x) => Math.round(x / grid) * grid) as [number, number, number];
    const key = `${reach.toFixed(1)},${at}`;
    if (this.stirred || key !== this.lampAt || n >= 0) {
      const d = LAMP.clone();
      if (n >= 0) { const r = 0.055 * Math.sqrt(halton(n + 1, 2)), a = 2 * Math.PI * halton(n + 1, 3); d.x += r * Math.cos(a); d.y += r * Math.sin(a); }
      l.target.position.set(...at);
      l.position.set(...at).addScaledVector(d.normalize(), 700);
      l.target.updateMatrixWorld();
      l.updateMatrixWorld();
      const c = l.shadow.camera;
      c.left = c.bottom = -reach;
      c.right = c.top = reach;
      c.near = 250;
      c.far = 1200;
      c.updateProjectionMatrix();
      this.gl.shadowMap.needsUpdate = true;
      this.lampAt = n >= 0 ? '' : key;
    }
    l.shadow.radius = n < 0 ? Math.max(4.5, (1.5 * l.shadow.mapSize.x) / (2 * reach)) : 1.5;

    const wide = Math.min(1400, reach * 2.6), step = wide / 10, x = Math.round(v.at[0] / step) * step, y = Math.round(v.at[1] / step) * step, sky = `${wide.toFixed(1)},${x},${y}`;
    if (this.stirred || sky !== this.skyAt) {
      this.skyAt = sky;
      const c = this.skyCam;
      c.left = c.bottom = -wide / 2;
      c.right = c.top = wide / 2;
      c.position.set(x, y, 600);
      c.up.set(0, 1, 0);
      c.lookAt(x, y, 0);
      c.updateProjectionMatrix();
      c.updateMatrixWorld();
      stageUniforms.uSkyAt.value.set(x, y, wide, this.sky.width);
      for (const s of this.skins) s.mesh.material = s.height;
      this.hide(true);
      const env = this.world.environment, flag = this.gl.shadowMap.needsUpdate;
      this.world.environment = null;
      this.gl.shadowMap.needsUpdate = false;
      this.gl.setRenderTarget(this.sky);
      this.gl.setClearColor(0x000000, 0);
      this.gl.clear();
      this.gl.render(this.world, c);
      this.gl.shadowMap.needsUpdate = flag;
      this.world.environment = env;
      this.hide(false);
      for (const s of this.skins) s.mesh.material = s.full;
    }
    this.stirred = false;
  }

  /** Bench, backdrop, solder and clear plastic stay out of the helper pictures. */
  private hide(on: boolean, bench = true): void {
    if (bench) this.bench.visible = !on;
    this.back.visible = !on;
    if (bench) this.beads.domes.visible = this.beads.bars.visible = !on;
    for (const id of ['sleeve-in', 'sleeve-switched']) this.pieces.get(id)!.node.visible = !on;
  }

  /** What lies inside the box, small and without the shell, for the shell to let through. */
  private peek(): void {
    const empty = this.time < this.boxed;
    stageUniforms.uHintOn.value = this.plain || empty ? 0 : 1;
    if (this.plain || empty) return;
    const shell = SHELL.map((id) => this.pieces.get(id)!.node);
    for (const s of shell) s.visible = false;
    this.hide(true, false);
    stageUniforms.uPass.value = 1;
    stageUniforms.uHintOn.value = 0;
    const flag = this.gl.shadowMap.needsUpdate;
    this.gl.shadowMap.needsUpdate = false;
    stageUniforms.uBgSize.value.set(this.hint.width, this.hint.height);
    this.gl.setRenderTarget(this.hint);
    this.gl.setClearColor(0x000000, 0);
    this.gl.clear();
    this.gl.render(this.world, this.cam);
    this.gl.shadowMap.needsUpdate = flag;
    stageUniforms.uPass.value = 0;
    stageUniforms.uHintOn.value = 1;
    this.hide(false, false);
    for (const s of shell) s.visible = true;
    stageUniforms.uHint.value = this.hint.texture;
  }

  // --- drawing ---------------------------------------------------------------------

  private dpr = () => (this.plain ? 0.5 : Math.min(window.devicePixelRatio || 1, 2));

  private resize(): void {
    const w = Math.max(1, Math.round(this.canvas.clientWidth * this.dpr())), h = Math.max(1, Math.round(this.canvas.clientHeight * this.dpr()));
    if (this.frame && this.frame.width === w && this.frame.height === h) return;
    this.gl.setSize(w, h, false);
    const full = this.gl.extensions.has('EXT_color_buffer_float') && this.gl.extensions.has('OES_texture_float_linear');
    const make = (type: typeof HalfFloatType | typeof FloatType, samples: number, depth: boolean, k = 1) =>
      new WebGLRenderTarget(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), { type, samples, depthBuffer: depth, minFilter: LinearFilter, magFilter: LinearFilter });
    for (const t of [this.moving, this.frame, this.hint, ...(this.sum ?? [])]) t?.dispose();
    this.moving = make(HalfFloatType, this.plain ? 0 : 4, true, this.scale);
    this.frame = make(HalfFloatType, 0, true);
    this.hint = make(HalfFloatType, 0, true, 1 / 5);
    this.sum = [make(full ? FloatType : HalfFloatType, 0, false), make(full ? FloatType : HalfFloatType, 0, false)];
    this.still = 0;
  }

  private wake(): void {
    this.still = 0;
    if (!this.raf && !this.gone) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    if (this.gone) return;
    const gap = now - this.last, dt = Math.min(this.plain ? 0.2 : 0.045, Math.max(0, gap / 1000));
    this.last = now;
    if (!this.ready) return;
    this.pace(gap);

    let moving = this.advance(dt);
    if (!this.own) {
      const goal = this.track(this.time);
      if (this.join) {
        this.join.t += dt / this.join.time;
        this.view = between(this.join.from, goal, ease(this.join.t));
        if (this.join.t >= 1) this.join = null;
        moving = true;
      } else this.view = goal;
    }
    moving = this.glide(dt) || moving;
    moving = this.glow(dt) || moving;
    if (moving || this.stirred) this.still = 0;

    const limit = this.plain ? SAMPLES.plain : this.low ? SAMPLES.low : SAMPLES.high;
    if (this.still === 0) this.drawMoving();
    else this.drawStill(this.still - 1);
    this.still++;
    this.opts.onFrame();
    // scrolled away, everything waits until it is in view again
    if (!this.raf && this.seen && (moving || this.still <= limit)) this.raf = requestAnimationFrame(this.tick);
  };

  /** Fewer pixels while moving if this machine cannot keep up with its own screen. */
  private pace(gap: number): void {
    if (this.plain || this.still !== 1 || gap > 200) return;
    this.beat = Math.min(Math.max(7, gap), this.beat * 1.002);
    this.late = Math.max(0, this.late + (gap > this.beat * 1.45 ? 1 : -0.5));
    if (this.late > 12 && this.scale > 0.5) {
      this.scale -= 0.15;
      this.late = 0;
      this.moving.setSize(Math.round(this.frame.width * this.scale), Math.round(this.frame.height * this.scale));
    }
  }

  private glow(dt: number): boolean {
    let changing = false;
    const step = dt * 7;
    const set = (u: PieceUniforms, id: string) => {
      const want = this.lit?.has(id) ? 1 : 0, dim = this.lit && !want ? 1 : 0;
      for (const [x, to] of [[u.uGlow, want], [u.uDim, dim]] as const) {
        if (x.value === to) continue;
        x.value = Math.abs(x.value - to) <= step ? to : x.value + Math.sign(to - x.value) * step;
        changing = true;
      }
    };
    for (const p of this.pieces.values()) set(p.u, p.id);
    for (const [id, list] of this.strands) for (const { u } of list) set(u, id);
    return changing;
  }

  private draw(target: WebGLRenderTarget, n: number): void {
    this.gl.info.reset();
    this.shade(n);
    this.peek();
    stageUniforms.uBgSize.value.set(target.width, target.height);
    this.gl.setRenderTarget(target);
    this.gl.render(this.world, this.cam);
  }

  private blit(material: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.gl.setRenderTarget(target);
    this.gl.render(this.quad, this.quadCam);
  }

  private drawMoving(): void {
    if (this.stirred || this.inside) this.place();
    this.camera(0, 0);
    this.draw(this.moving, -1);
    this.show(0);
  }

  private drawStill(n: number): void {
    const k = this.dpr();
    this.camera((halton(n + 1, 2) - 0.5) / k, (halton(n + 1, 3) - 0.5) / k);
    this.draw(this.frame, n);
    const [a, b] = this.sum, u = this.average.uniforms;
    u.now.value = this.frame.texture;
    u.sum.value = a.texture;
    u.k.value = 1 / (n + 1);
    this.blit(this.average, b);
    this.sum = [b, a];
    this.camera(0, 0);
    this.show(smooth((n - 3) / 14));
  }

  private show(k: number): void {
    const u = this.final.uniforms;
    u.a.value = this.moving.texture;
    u.b.value = this.sum[0].texture;
    u.mixB.value = k;
    this.blit(this.final, null);
  }

  // --- pointer -----------------------------------------------------------------------

  private spin = { yaw: 0, pitch: 0 };

  private glide(dt: number): boolean {
    const s = this.spin;
    if (Math.abs(s.yaw) + Math.abs(s.pitch) < 0.6 || this.held.size) { s.yaw = s.pitch = 0; return false; }
    this.turn(s.yaw * dt, s.pitch * dt);
    const k = Math.exp(-dt * 6);
    s.yaw *= k;
    s.pitch *= k;
    return true;
  }

  private turn(yaw: number, pitch: number): void {
    this.view = { ...this.view, yaw: this.view.yaw + yaw, pitch: Math.max(4, Math.min(88, this.view.pitch + pitch)) };
  }

  private held = new Map<number, Vector2>();

  private pointer(): void {
    const el = this.canvas, on = { signal: this.abort.signal };
    // Phones take the graphics context away from pages in the background. Three rebuilds the rest by itself.
    el.addEventListener('webglcontextrestored', () => { if (this.ready) { this.light(); this.floor(); } this.stirred = true; this.wake(); }, on);
    let travelled = 0, began = 0, stamp = 0;
    const grab = () => { this.own = true; this.join = null; };
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 2) return;
      el.setPointerCapture(e.pointerId);
      if (!this.held.size) { travelled = 0; began = e.timeStamp; }
      this.held.set(e.pointerId, new Vector2(e.clientX, e.clientY));
      this.spin.yaw = this.spin.pitch = 0;
      stamp = e.timeStamp;
    }, on);
    el.addEventListener('pointermove', (e) => {
      const p = this.held.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      travelled += Math.hypot(dx, dy);
      if (travelled < 5) return;
      grab();
      const others = [...this.held.entries()].filter(([id]) => id !== e.pointerId).map(([, q]) => q);
      if (others.length) {
        const q = others[0];
        const before = p.distanceTo(q), after = Math.hypot(e.clientX - q.x, e.clientY - q.y);
        this.zoom(before / Math.max(20, after));
        this.pan(dx / 2, dy / 2);
      } else if (e.buttons & 2 || e.shiftKey) this.pan(dx, dy);
      else {
        const k = 0.32;
        this.turn(-dx * k, dy * k);
        const dt = Math.max(0.008, (e.timeStamp - stamp) / 1000);
        this.spin = { yaw: (-dx * k) / dt, pitch: (dy * k) / dt };
      }
      stamp = e.timeStamp;
      p.set(e.clientX, e.clientY);
      this.wake();
    }, on);
    const up = (e: PointerEvent) => {
      if (!this.held.delete(e.pointerId)) return;
      if (e.type === 'pointerup' && travelled < 6 && e.timeStamp - began < 500) this.pick(e);
      if (e.timeStamp - stamp > 60 || this.opts.reducedMotion || this.held.size) this.spin.yaw = this.spin.pitch = 0;
      const cap = 260;
      this.spin.yaw = Math.max(-cap, Math.min(cap, this.spin.yaw));
      this.spin.pitch = Math.max(-cap, Math.min(cap, this.spin.pitch));
      if (travelled >= 5) this.wake();
    };
    el.addEventListener('pointerup', up, on);
    el.addEventListener('pointercancel', up, on);
    el.addEventListener('contextmenu', (e) => e.preventDefault(), on);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      grab();
      this.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.012 : 0.0022)));
      this.wake();
    }, { ...on, passive: false });
  }

  private zoom(k: number): void {
    this.view = { ...this.view, size: Math.max(7, Math.min(260, this.view.size * k)) };
  }

  private pan(dx: number, dy: number): void {
    const h = this.canvas.clientHeight || 1, d = this.cam.position.distanceTo(new Vector3(...this.view.at));
    const mm = (2 * d * Math.tan((FOV * RAD) / 2)) / h, e = this.cam.matrixWorld.elements, at = this.view.at;
    const lim = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
    this.view = {
      ...this.view,
      at: [
        lim(at[0] - e[0] * dx * mm + e[4] * dy * mm, -300, 300),
        lim(at[1] - e[1] * dx * mm + e[5] * dy * mm, -300, 200),
        lim(at[2] - e[2] * dx * mm + e[6] * dy * mm, -10, 180),
      ],
    };
  }

  private pick(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2((x / r.width) * 2 - 1, 1 - (y / r.height) * 2), this.cam);
    const hits = ray.intersectObjects([...this.pieces.values()].filter((p) => p.node.visible).map((p) => p.node), true);
    let best = Infinity, id: string | null = null;
    for (const hit of hits) {
      const p = this.pieces.get(hit.object.userData.piece as string)!, c = p.u.uCut.value;
      if (p.u.uCutOn.value && hit.point.x * c.x + hit.point.y * c.y + hit.point.z * c.z > c.w) continue;
      best = hit.distance;
      id = p.id;
      break;
    }
    // wires are bent on the graphics card, so they are found by their centre lines
    const q = new Vector3();
    for (const s of this.cables.strands) {
      for (let i = 0; i < s.n; i++) {
        q.set(s.at[4 * i], s.at[4 * i + 1], s.at[4 * i + 2]);
        const d = ray.ray.direction.dot(q.clone().sub(ray.ray.origin));
        if (d < best - 0.2 && ray.ray.distanceToPoint(q) < s.at[4 * i + 3] + 0.5) { best = d; id = s.id; }
      }
    }
    this.opts.onPick(id && id in PART_OF ? PART_OF[id] : null, x, y);
  }

  dispose(): void {
    this.gone = true;
    cancelAnimationFrame(this.raf);
    this.play?.done();
    this.abort.abort();
    this.resizer.disconnect();
    this.watch.disconnect();
    for (const s of this.skins) s.height.dispose();
    this.world.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.geometry.dispose();
      for (const x of [m.material].flat()) x.dispose();
    });
    this.look.dispose();
    this.table?.dispose();
    this.room?.dispose();
    this.planks?.dispose();
    for (const t of [this.moving, this.frame, this.hint, this.sky, ...this.sum]) t.dispose();
    this.gl.dispose();
  }
}
