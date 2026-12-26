/**
 * The 3D stage: loads the rig, plays the steps, draws the picture.
 *
 * `motion.ts` says where everything is, `look.ts` what it is made of. This file
 * owns the camera, the pointer, the lights and the frame loop. While anything
 * moves it draws one frame at a time; once still, it averages slightly shifted
 * frames into a clean picture and then stops, so an idle page costs nothing.
 */
import {
  Color,
  DirectionalLight,
  FloatType,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  Object3D,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  RingGeometry,
  Scene as Scene3,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type Material,
  type ShaderMaterial,
} from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import rig from './rig.json';
import { averageMaterial, backdrop, backdropLight, finalMaterial, Look, pieceUniforms, stageUniforms, studio, type PieceUniforms } from './look.ts';
import { LoomWire, type LoomPose, type LoomPull } from './loom.ts';
import { blend, plan, sceneAt, smooth, Toy, UNITS, type Scene } from './motion.ts';
import { PART_OF } from './parts.ts';
import { STEPS } from './steps.ts';
import type { Driver, Label, Unit, View } from './types.ts';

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

interface Piece {
  id: string;
  /** Name used in steps.ts: `driver` for whichever driver is chosen. */
  key: string;
  driver: Driver | null;
  unit: Unit | null;
  node: Object3D;
  home: Matrix4;
  u: PieceUniforms;
  ends: [Unit | null, Unit | null] | null;
}

const RAD = Math.PI / 180;
const FOV = 24;
const SHELL = ['base', 'lid', 'arm'];
const FEET = ['foot-1', 'foot-2', 'foot-3', 'foot-4'];
const BLEND_S = 0.8;
const SAMPLES = { high: 96, low: 48, plain: 2 };

const UNIT_OF: Record<string, Unit> = {};
const assign = (unit: Unit, ids: string[]) => ids.forEach((id) => (UNIT_OF[id] = unit));
assign('board', ['protoboard', 'nano-socket-a', 'nano-socket-d', 'driver-socket-motor', 'driver-socket-logic', 'header-coil', 'cap-electrolytic', 'cap-ceramic', 'nano', 'driver-drv8825', 'driver-tmc2209',
  'solder-side-drv8825', 'solder-side-tmc2209', 'coil-plug', ...rig.wires.map((w) => w.id)]);
assign('lid', ['lid']);
assign('motor', ['bracket', 'motor', 'motor-shaft', 'motor-heatsink', 'motor-plug']);
assign('arm', ['arm', 'bearing', 'as5600', 'encoder-socket-power', 'encoder-socket-i2c']);
assign('pendulum', ['pendulum', 'coin', 'magnet']);

/** Low-discrepancy sequence, so that few samples already cover the lights evenly. */
const halton = (i: number, base: number) => {
  let f = 1, r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) { f /= base; r += f * (n % base); }
  return r;
};

export class Stage {
  /** True while a step is playing. */

  private readonly canvas: HTMLCanvasElement;
  private readonly opts: StageOptions;
  private readonly gl: WebGLRenderer;
  private readonly world = new Scene3();
  private readonly cam = new PerspectiveCamera(FOV, 1, 20, 5000);
  private readonly look: Look;
  private readonly pieces = new Map<string, Piece>();
  private readonly looms: { piece: Piece; wire: LoomWire }[] = [];
  private readonly key = new DirectionalLight(0xffffff, 1);
  private readonly dome: DirectionalLight[] = [];
  private readonly floor: Mesh;
  private readonly low: boolean;
  private readonly unitM: Record<Unit, Matrix4> = { board: new Matrix4(), motor: new Matrix4(), lid: new Matrix4(), arm: new Matrix4(), pendulum: new Matrix4() };

  private driver: Driver;
  private theme: 'light' | 'dark';
  private step = 0;
  private live: Scene = sceneAt(0, 1e3);
  private view: View = { ...STEPS[0].shot.view };
  private goal: View = this.view;
  private inset = { top: 0, right: 0, bottom: 0, left: 0 };
  private inside = false;
  private lit: ReadonlySet<string> | null = null;
  private toy: Toy | null = null;

  private animate: ((dt: number) => boolean) | null = null;
  private overtake: (() => void) | null = null;
  private cameraMove: ((dt: number) => boolean) | null = null;

  private raf = 0;
  private last = 0;
  private still = 0;
  private ready = false;
  private gone = false;
  private slow = 0;
  private readonly plain: boolean;
  private room?: WebGLRenderTarget;
  private motionScale = 1;
  private moving!: WebGLRenderTarget;
  private frame!: WebGLRenderTarget;
  private sum!: [WebGLRenderTarget, WebGLRenderTarget];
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

    this.gl = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.gl.setPixelRatio(1);
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = PCFShadowMap;
    this.gl.info.autoReset = false;

    this.cam.up.set(0, 0, 1);
    this.world.add(backdrop());
    this.floor = new Mesh(new RingGeometry(0, 900, 96, 1));
    const fu = pieceUniforms();
    // No graphics card, as in a virtual machine or a test run: keep the guide usable, without the studio light.
    const info = this.gl.getContext().getExtension('WEBGL_debug_renderer_info');
    this.plain = Boolean(info) && /swiftshader|llvmpipe|softpipe|basic render/i.test(String(this.gl.getContext().getParameter(info!.UNMASKED_RENDERER_WEBGL)));
    this.look = new Look(`${opts.base}assembly/`, this.low ? 4 : 8, !this.plain);
    this.floor.material = this.look.floor(fu, 150, 420);
    this.floor.receiveShadow = true;
    this.world.add(this.floor);

    const size = this.plain ? 512 : this.low ? 1024 : 2048;
    for (const l of [this.key, ...Array.from({ length: this.plain ? 1 : this.low ? 2 : 3 }, () => new DirectionalLight(0xffffff, 1))]) {
      l.castShadow = !this.plain || l === this.key;
      l.shadow.mapSize.set(size, size);
      l.shadow.bias = -0.0006;
      l.shadow.normalBias = 0.12;
      l.shadow.radius = 1.5;
      if (l !== this.key) this.dome.push(l);
      this.world.add(l, l.target);
    }

    this.quad = new Mesh(new PlaneGeometry(2, 2), this.final);
    this.quad.frustumCulled = false;
    this.setTheme(opts.theme);
    this.pointer();
    this.resize();
    this.resizer = new ResizeObserver(() => { this.resize(); this.wake(); });
    this.resizer.observe(canvas);
  }

  async load(): Promise<void> {
    const { base } = this.opts;
    const draco = new DRACOLoader().setDecoderPath(`${base}draco/`);
    const loader = new GLTFLoader().setDRACOLoader(draco);
    const [gltf, loom] = await Promise.all([
      loader.loadAsync(`${base}assembly/rig.glb`, (e) => this.opts.onProgress(0.85 * Math.min(1, e.loaded / (e.total || 1.6e6)))),
      fetch(`${base}assembly/loom.json`).then((r) => {
        if (!r.ok) throw new Error('assembly: loom.json did not load');
        return r.json() as Promise<Record<LoomPose, number[][]>>;
      }),
    ]);
    draco.dispose();
    const scale = new Matrix4().makeScale(1000, 1000, 1000);
    for (const node of [...gltf.scene.children]) {
      node.updateMatrix();
      const id = node.name;
      const cable = (rig.cables as Record<string, { start: Unit | null; end: Unit | null; lets: number[]; takes: number[] }>)[id];
      const wire = cable !== undefined || rig.wires.some((w) => w.id === id);
      const u = pieceUniforms();
      if (cable) {
        u.uLets.value.set(cable.lets[0], cable.lets[1]);
        u.uTakes.value.set(cable.takes[0], cable.takes[1]);
        if (!cable.start) u.uLets.value.set(-2, -1);
        if (!cable.end) u.uTakes.value.set(2, 3);
      } else if (wire) {
        u.uLets.value.set(-2, -1);
        u.uTakes.value.set(2, 3);
      }
      this.add(id, node, scale.clone().multiply(node.matrix), u, wire, cable ? [cable.start, cable.end] : null);
    }
    const names = rig.loom.wires, covers = rig.loom.covers as Record<string, string>;
    names.forEach((n, i) => {
      const poses = Object.fromEntries(Object.entries(loom).map(([k, w]) => [k, Float32Array.from(w[i], (v) => v / 100)])) as Record<LoomPose, Float32Array>;
      const w = new LoomWire(poses, rig.loom.radius);
      const u = pieceUniforms();
      u.uLets.value.set(-2, -1);
      u.uTakes.value.set(2, 3);
      const mesh = new Mesh(w.geometry, [this.look.material(covers[n], u, true, false), this.look.material('tin', u, true, false)]);
      const id = `loom-${n}`;
      this.add(id, mesh, new Matrix4(), u, true, null);
      this.looms.push({ piece: this.pieces.get(id)!, wire: w });
    });
    this.opts.onProgress(0.92);
    await this.look.ready();
    this.light();
    this.apply(this.live);
    this.lights(-1);
    this.placeCamera(0, 0);
    this.gl.setRenderTarget(this.moving);                   // programs differ between a target and the screen
    await this.gl.compileAsync(this.world, this.cam);
    this.opts.onProgress(1);
    this.ready = true;
    this.wake();
  }

  private add(id: string, node: Object3D, home: Matrix4, u: PieceUniforms, cable: boolean, ends: Piece['ends']): void {
    const driver = id.endsWith('-drv8825') ? 'drv8825' : id.endsWith('-tmc2209') ? 'tmc2209' : null;
    const key = driver ? id.replace(`-${driver}`, '') : id.startsWith('loom-') ? 'loom' : id;
    const canCut = [...SHELL, ...FEET, 'bearing', 'pendulum'].includes(id);
    const depth = this.look.shadow(u, cable, SHELL.includes(id) ? 0.42 : 0);
    node.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      if (!id.startsWith('loom-')) {
        const old = m.material as Material;
        m.material = this.look.material(old.name, u, cable, canCut);
        old.dispose();
      }
      m.castShadow = (m.material as Material).name !== 'sleeve_clear';
      m.receiveShadow = true;
      m.customDepthMaterial = depth;
      m.frustumCulled = false;
      m.userData.piece = id;
    });
    node.matrixAutoUpdate = false;
    node.matrix.copy(home);
    this.world.add(node);
    this.pieces.set(id, { id, key, driver, unit: UNIT_OF[id] ?? null, node, home, u, ends });
  }

  // --- steps -----------------------------------------------------------------

  /** Play or jump to a step. Resolves when it is finished, or when another call overtakes it. */
  go(index: number, o: { animate: boolean }): Promise<void> {
    const from = this.step, to = Math.max(0, Math.min(STEPS.length - 1, index));
    this.overtake?.();
    this.toy = null;
    this.step = to;
    this.goal = { ...STEPS[to].shot.view };
    const total = plan(STEPS[to].shot).total;
    if (!o.animate || this.opts.reducedMotion) {
      this.live = sceneAt(to, 1e3);
      this.view = { ...this.goal };
      this.cameraMove = null;
      this.wake();
      return new Promise((done) => requestAnimationFrame(() => done()));
    }
    // One step back plays the step in reverse first.
    const undo = to === from - 1 ? Math.min(plan(STEPS[from].shot).total, 6) : 0;
    const undoFrom = plan(STEPS[from].shot).total;
    const speed = undo ? undo / Math.min(1.5, Math.max(0.5, undo * 0.45)) : 1;
    const back = to < from;
    let t = 0;
    let start: Scene | null = null;
    const target = sceneAt(to, back ? 1e3 : 0);
    if (!undo) this.moveCamera(this.goal, 1.1);
    return new Promise((done) => {
      const finish = () => {
        this.animate = null;
        this.overtake = null;
        const play = STEPS[to].shot.play;
        if (play && this.step === to) this.toy = new Toy(play);
        done();
      };
      this.overtake = finish;
      this.animate = (dt) => {
        t += dt;
        if (undo && t * speed < undo) {
          this.live = sceneAt(from, undoFrom - t * speed);
          return true;
        }
        const a = t - undo / speed;
        if (!start) {
          start = this.live;
          if (undo) this.moveCamera(this.goal, 1.1);
        }
        if (a < BLEND_S) this.live = blend(start, target, a / BLEND_S);
        else if (back) { this.live = target; finish(); return false; }
        else if (a < BLEND_S + total) this.live = sceneAt(to, a - BLEND_S);
        else { this.live = sceneAt(to, 1e3); finish(); return false; }
        return true;
      };
      this.wake();
    });
  }

  /** Play the current step again from its start. */
  replay(): Promise<void> {
    const i = this.step, total = plan(STEPS[i].shot).total;
    this.overtake?.();
    this.toy = null;
    const target = sceneAt(i, 0), start = this.live;
    let t = 0;
    this.goal = { ...STEPS[i].shot.view };
    this.moveCamera(this.goal, 0.9);
    if (this.opts.reducedMotion || (!total && !STEPS[i].shot.play)) {
      this.live = sceneAt(i, 1e3);
      this.wake();
      return Promise.resolve();
    }
    return new Promise((done) => {
      const finish = () => {
        this.animate = null;
        this.overtake = null;
        const play = STEPS[i].shot.play;
        if (play && this.step === i) this.toy = new Toy(play);
        done();
      };
      this.overtake = finish;
      this.animate = (dt) => {
        t += dt;
        if (t < 0.6) this.live = blend(start, target, t / 0.6);
        else if (t < 0.6 + total) this.live = sceneAt(i, t - 0.6);
        else { this.live = sceneAt(i, 1e3); finish(); return false; }
        return true;
      };
      this.wake();
    });
  }

  /** Bring the camera back to the step's own view. */
  resetView(): void {
    this.moveCamera(this.goal, 0.8);
  }

  setDriver(d: Driver): void {
    this.driver = d;
    this.wake();
  }

  setTheme(t: 'light' | 'dark'): void {
    const changed = t !== this.theme;
    this.theme = t;
    const e = this.exposure();
    this.final.uniforms.exposure.value = e;
    stageUniforms.uBgIn.value.copy(backdropLight(t === 'dark' ? '#4a525c' : '#fbfcfd', e));
    stageUniforms.uBgOut.value.copy(backdropLight(t === 'dark' ? '#1c2026' : '#dce2e8', e));
    if (changed && this.ready) {
      this.light();
    }
    this.wake();
  }
  /** Reflections. Also after a lost context, which takes the drawn picture of the studio with it. */
  private light(): void {
    this.room?.dispose();
    this.room = studio(this.gl, this.theme === 'dark');
    this.world.environment = this.room.texture;
  }

  private exposure = () => (this.theme === 'dark' ? 0.92 : 1.02);

  /** Slice the box open to look inside. */
  setInside(on: boolean): void {
    this.inside = on;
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
  project(l: Pick<Label, 'at' | 'unit'>): { x: number; y: number; visible: boolean } {
    const p = new Vector3(...l.at);
    if (l.unit) p.applyMatrix4(this.unitM[l.unit]);
    p.project(this.cam);
    return { x: ((p.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - p.y) / 2) * this.canvas.clientHeight, visible: p.z < 1 };
  }

  // --- placing ---------------------------------------------------------------

  private apply(s: Scene): void {
    const M = this.unitM, T = new Matrix4(), R = new Matrix4();
    for (const u of UNITS) M[u].makeTranslation(...s.lift[u]);
    const turn = this.toy?.arm ?? 0, swing = this.toy?.swing ?? 0;
    M.arm.multiply(R.makeRotationZ(turn));
    T.makeTranslation(...s.lift.pendulum);
    M.pendulum.copy(M.arm).multiply(T);
    if (swing) M.pendulum.multiply(T.makeTranslation(0, 0, 89)).multiply(R.makeRotationY(swing)).multiply(T.makeTranslation(0, 0, -89));

    const cut = this.cut(s);
    for (const p of this.pieces.values()) {
      const right = !p.driver || p.driver === this.driver;
      const loom = p.key === 'loom';
      const fade = !right ? 0 : loom ? s.loom.fade : (s.fade[p.key] ?? 0);
      p.node.visible = fade > 0.002 && (s.drawn[p.key] ?? 1) > 0;
      if (!p.node.visible) continue;
      p.u.uFade.value = fade;
      p.u.uReveal.value = s.drawn[p.key] ?? 1;
      const at = s.shift[p.key];
      if (!p.ends && !loom) {
        const m = p.node.matrix;
        m.identity();
        if (p.unit) m.copy(M[p.unit]);
        if (at) m.multiply(T.makeTranslation(...at));
        m.multiply(p.home);
        p.node.matrixWorldNeedsUpdate = true;
      }
      if (p.ends) {
        if (p.ends[0]) p.u.uMoveA.value.copy(M[p.ends[0]]);
        if (p.ends[1]) p.u.uMoveB.value.copy(M[p.ends[1]]);
      }
      const isCut = cut && cut.parts.includes(p.id);
      p.u.uCutOn.value = isCut ? 1 : 0;
      if (isCut) p.u.uCut.value.set(cut.n[0], cut.n[1], cut.n[2], cut.at + (1 - smooth(cut.k)) * 90);
    }
    if (s.loom.fade > 0 && s.loom.to !== 'none') {
      const v = (u: Unit) => new Vector3(...s.lift[u]);
      const pull: LoomPull = { board: v('board'), lid: v('lid'), arm: v('arm'), turn };
      for (const { wire } of this.looms) wire.update(s.loom.from as LoomPose, s.loom.to as LoomPose, s.loom.mix, pull);
    }
    this.floor.position.z = s.bench;
    this.floor.visible = this.view.pitch > -2;
  }

  private cut(s: Scene): Scene['cut'] {
    if (!this.inside || s.cut) return s.cut;
    const x = Math.sin(this.view.yaw * RAD), y = -Math.cos(this.view.yaw * RAD);
    // The arm on the bench opens lengthwise. On the rig it stays whole and the box opens.
    if ((s.fade.base ?? 0) < 0.5) return { parts: ['arm', 'bearing'], n: [Math.sign(x) || 1, 0, 0], at: 0, k: 1 };
    const n: [number, number, number] = Math.abs(x) > Math.abs(y) ? [Math.sign(x), 0, 0] : [0, Math.sign(y), 0];
    return { parts: ['base', 'lid', ...FEET], n, at: n[0] || n[1] > 0 ? 24 : 8, k: 1 };
  }

  private moveCamera(to: View, seconds: number): void {
    const a = { ...this.view }, b = { ...to };
    let turn = (b.yaw - a.yaw) % 360;
    if (turn > 180) turn -= 360;
    if (turn < -180) turn += 360;
    let t = 0;
    if (this.opts.reducedMotion) seconds = 0;
    this.cameraMove = (dt) => {
      t += dt;
      const k = seconds ? smooth(t / seconds) : 1;
      // pull back a little when the two views are far apart
      const far = Math.min(1, Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) / 90 + Math.abs(turn) / 240);
      this.view = {
        yaw: a.yaw + turn * k,
        pitch: a.pitch + (b.pitch - a.pitch) * k,
        at: [a.at[0] + (b.at[0] - a.at[0]) * k, a.at[1] + (b.at[1] - a.at[1]) * k, a.at[2] + (b.at[2] - a.at[2]) * k],
        size: (a.size + (b.size - a.size) * k) * (1 + 0.22 * far * Math.sin(Math.PI * k)),
      };
      return k < 1;
    };
    this.wake();
  }

  private placeCamera(jx: number, jy: number): void {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1, i = this.inset, v = this.view;
    const aw = Math.max(80, w - i.left - i.right), ah = Math.max(80, h - i.top - i.bottom);
    const half = Math.tan((FOV * RAD) / 2);
    const d = v.size / (half * Math.min(ah, aw) / h);
    const yaw = v.yaw * RAD, pitch = v.pitch * RAD;
    const c = this.cam;
    c.aspect = w / h;
    c.near = Math.max(5, d - 700);
    c.far = d + 1600;
    c.position.set(v.at[0] + d * Math.sin(yaw) * Math.cos(pitch), v.at[1] - d * Math.cos(yaw) * Math.cos(pitch), v.at[2] + d * Math.sin(pitch));
    c.up.set(0, 0, 1);
    if (Math.abs(v.pitch) > 88) c.up.set(-Math.sin(yaw), Math.cos(yaw), 0);
    c.lookAt(...v.at);
    const ox = (i.left - i.right) / 2, oy = (i.top - i.bottom) / 2;
    c.setViewOffset(w, h, -ox + jx, -oy + jy, w, h);
    c.updateMatrixWorld();
    stageUniforms.uBgAt.value.set(0.5 + ox / w, 0.52 - oy / h, 1.05 * (aw / h), 0.95 * (ah / h));
    stageUniforms.uBlurPx.value = Math.max(1, (this.dpr() * (1.7 * h * 0.5)) / (half * d));
  }

  // --- light -----------------------------------------------------------------

  /** `n < 0`: the fixed set used while moving. Otherwise the n-th sample of the area lights. */
  private lights(n: number): void {
    const v = this.view, g = this.goal;
    const yaw = g.yaw * RAD;
    const under = smooth((-v.pitch - 2) / 14);
    const flip = 1 - 2 * under;
    const at = new Vector3(v.at[0], v.at[1], v.at[2]);
    const reach = Math.min(190, Math.max(64, v.size * 1.7));
    const dark = this.theme === 'dark';
    let sum = 0, floor = 0;
    const put = (l: DirectionalLight, x: number, y: number, z: number, power: number, tint: Color) => {
      const d = new Vector3(x * Math.cos(yaw) - y * Math.sin(yaw), x * Math.sin(yaw) + y * Math.cos(yaw), z * flip).normalize();
      l.position.copy(at).addScaledVector(d, 600);
      l.target.position.copy(at);
      l.target.updateMatrixWorld();
      l.intensity = power;
      l.color.copy(tint);
      const c = l.shadow.camera;
      if (c.right !== reach) {
        c.left = c.bottom = -reach;
        c.right = c.top = reach;
        c.near = 200;
        c.far = 1000;
        c.updateProjectionMatrix();
      }
      const p = power * (tint.r + tint.g + tint.b) / 3;
      sum += p;
      floor += p * Math.max(0, d.z);
    };
    const kx = -0.43, ky = -0.55, kz = 0.8;
    let jx = 0, jy = 0;
    if (n >= 0) {
      const r = Math.sqrt(halton(n + 1, 2)), a = 2 * Math.PI * halton(n + 1, 3);
      jx = 0.24 * r * Math.cos(a);
      jy = 0.24 * r * Math.sin(a);
    }
    put(this.key, kx + jx, ky + jy, kz, Math.PI * (dark ? 0.8 : 0.78), new Color('#fff3e6'));
    const K = this.dome.length;
    this.dome.forEach((l, i) => {
      let z = 0.5, a = 0.9 + (2 * Math.PI * i) / K;
      if (n >= 0) {
        z = 0.03 + 0.97 * halton(n + 1, 5);
        a = (2 * Math.PI * (i + halton(n + 1, 7))) / K;
      }
      const c = Math.sqrt(1 - z * z);
      const sky = n >= 0 ? 0.62 + 0.76 * z : 1;
      put(l, c * Math.cos(a), c * Math.sin(a), z, ((2 * Math.PI) / K) * (dark ? 0.36 : 0.5) * sky, new Color('#eef4ff'));
    });
    stageUniforms.uLightSum.value = sum;
    stageUniforms.uFloorSum.value = Math.max(0.001, floor);
    this.world.environmentRotation.set(Math.PI * under, 0, yaw, 'ZXY');
  }

  // --- drawing ---------------------------------------------------------------

  private dpr = () => (this.plain ? 0.5 : Math.min(window.devicePixelRatio || 1, 2));

  private resize(): void {
    const w = Math.max(1, Math.round(this.canvas.clientWidth * this.dpr())), h = Math.max(1, Math.round(this.canvas.clientHeight * this.dpr()));
    if (this.frame && this.frame.width === w && this.frame.height === h) return;
    this.gl.setSize(w, h, false);
    const full = this.gl.extensions.has('EXT_color_buffer_float') && this.gl.extensions.has('OES_texture_float_linear');
    const make = (type: typeof HalfFloatType | typeof FloatType, samples: number, depth: boolean, k = 1) =>
      new WebGLRenderTarget(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), { type, samples, depthBuffer: depth, minFilter: LinearFilter, magFilter: LinearFilter });
    this.moving?.dispose();
    this.frame?.dispose();
    this.sum?.forEach((t) => t.dispose());
    this.moving = make(HalfFloatType, this.plain ? 0 : 4, true, this.motionScale);
    this.frame = make(HalfFloatType, 0, true);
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
    const dt = Math.min(this.plain ? 0.5 : 0.05, Math.max(0, (now - this.last) / 1000));
    if (now - this.last > 26 && this.still === 0) this.slow++;
    else this.slow = Math.max(0, this.slow - 0.25);
    this.last = now;
    if (!this.ready) return;

    let moving = false;
    if (this.animate) moving = this.animate(dt) || moving;
    if (this.cameraMove) {
      moving = true;
      if (!this.cameraMove(dt)) this.cameraMove = null;
    }
    if (this.toy) {
      if (!this.toy.done) {
        this.toy.step(dt);
        moving = true;
      } else if (!this.toy.holds) this.toy = null;
    }
    moving = this.glide(dt) || moving;
    moving = this.fadeGlow(dt) || moving;
    if (moving) this.still = 0;

    const limit = this.plain ? SAMPLES.plain : this.low ? SAMPLES.low : SAMPLES.high;
    if (this.still === 0) this.drawMoving();
    else this.drawStill(this.still - 1);
    this.still++;
    this.opts.onFrame();
    if (moving || this.still <= limit) this.raf = requestAnimationFrame(this.tick);
  };

  private fadeGlow(dt: number): boolean {
    let changing = false;
    const step = dt * 7;
    for (const p of this.pieces.values()) {
      const want = this.lit?.has(p.id) || this.lit?.has(p.key) ? 1 : 0;
      const g = p.u.uGlow, d = p.u.uDim, dim = this.lit && !want ? 1 : 0;
      for (const [x, to] of [[g, want], [d, dim]] as const) {
        if (x.value === to) continue;
        x.value = Math.abs(x.value - to) <= step ? to : x.value + Math.sign(to - x.value) * step;
        changing = true;
      }
    }
    return changing;
  }

  private draw(target: WebGLRenderTarget, n: number): void {
    stageUniforms.uFrame.value = n < 0 ? 0 : n % 64;
    stageUniforms.uBgSize.value.set(target.width, target.height);
    this.lights(n);
    // One picture has to do while things move, so its shadows are soft by themselves.
    this.key.shadow.radius = n < 0 ? 9 : 1.5;
    for (const l of this.dome) l.shadow.radius = n < 0 ? 44 : 1.5;
    this.gl.setRenderTarget(target);
    this.gl.info.reset();
    this.gl.render(this.world, this.cam);
  }

  private blit(material: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.quad.material = material;
    const shadows = this.gl.shadowMap.autoUpdate;
    this.gl.shadowMap.autoUpdate = false;
    this.gl.setRenderTarget(target);
    this.gl.render(this.quad, this.quadCam);
    this.gl.shadowMap.autoUpdate = shadows;
  }

  private drawMoving(): void {
    if (this.slow > 14 && this.motionScale > 0.55) {
      this.motionScale -= 0.2;
      this.slow = 0;
      this.moving.setSize(Math.round(this.frame.width * this.motionScale), Math.round(this.frame.height * this.motionScale));
    }
    this.apply(this.live);
    this.placeCamera(0, 0);
    this.draw(this.moving, -1);
    this.show(0);
  }

  private drawStill(n: number): void {
    const k = this.dpr();
    this.placeCamera((halton(n + 1, 2) - 0.5) / k, (halton(n + 1, 3) - 0.5) / k);
    this.draw(this.frame, n);
    const [a, b] = this.sum;
    const u = this.average.uniforms;
    u.now.value = this.frame.texture;
    u.sum.value = a.texture;
    u.k.value = 1 / (n + 1);
    this.blit(this.average, b);
    this.sum = [b, a];
    this.placeCamera(0, 0);
    this.show(smooth((n - 5) / 18));
  }

  private show(k: number): void {
    const u = this.final.uniforms;
    u.a.value = this.moving.texture;
    u.b.value = this.sum[0].texture;
    u.mixB.value = k;
    this.blit(this.final, null);
  }

  // --- pointer ---------------------------------------------------------------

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
    this.view = { ...this.view, yaw: this.view.yaw + yaw, pitch: Math.max(-80, Math.min(86, this.view.pitch + pitch)) };
  }

  private held = new Map<number, Vector2>();

  private pointer(): void {
    const el = this.canvas, on = { signal: this.abort.signal };
    // Phones take the graphics context away from pages in the background. Three rebuilds the rest by itself.
    el.addEventListener('webglcontextrestored', () => { if (this.ready) this.light(); this.wake(); }, on);
    let travelled = 0, began = 0, stamp = 0;
    const grab = () => { this.cameraMove = null; };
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
      this.wake();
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
    this.view = { ...this.view, size: Math.max(7, Math.min(170, this.view.size * k)) };
  }

  private pan(dx: number, dy: number): void {
    const h = this.canvas.clientHeight || 1, d = this.cam.position.distanceTo(new Vector3(...this.view.at));
    const mm = (2 * d * Math.tan((FOV * RAD) / 2)) / h;
    const e = this.cam.matrixWorld.elements;
    const at = this.view.at;
    const lim = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
    this.view = {
      ...this.view,
      at: [
        lim(at[0] - e[0] * dx * mm + e[4] * dy * mm, -90, 90),
        lim(at[1] - e[1] * dx * mm + e[5] * dy * mm, -110, 90),
        lim(at[2] - e[2] * dx * mm + e[6] * dy * mm, -10, 160),
      ],
    };
  }

  private pick(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2((x / r.width) * 2 - 1, 1 - (y / r.height) * 2), this.cam);
    const seen = [...this.pieces.values()].filter((p) => p.node.visible && p.u.uFade.value > 0.5);
    for (const { node } of seen) node.updateMatrixWorld();
    const hits = ray.intersectObjects(seen.map((p) => p.node), true);
    for (const hit of hits) {
      const p = this.pieces.get(hit.object.userData.piece as string)!;
      const c = p.u.uCut.value;
      if (p.u.uCutOn.value && hit.point.x * c.x + hit.point.y * c.y + hit.point.z * c.z > c.w) continue;
      this.opts.onPick(p.key === 'loom' ? 'loom' : (PART_OF[p.id] ?? null), x, y);
      return;
    }
    this.opts.onPick(null, x, y);
  }

  dispose(): void {
    this.gone = true;
    cancelAnimationFrame(this.raf);
    this.overtake?.();
    this.abort.abort();
    this.resizer.disconnect();
    this.world.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.geometry.dispose();
      for (const x of [m.material].flat()) x.dispose();
    });
    this.look.dispose();
    this.room?.dispose();
    for (const t of [this.moving, this.frame, ...this.sum]) t.dispose();
    this.gl.dispose();
  }
}

