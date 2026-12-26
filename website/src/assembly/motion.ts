/** Where everything is at any moment of any step. Plain numbers, no drawing. */
import { STEPS } from './steps.ts';
import type { Loom, Shot, Unit, Vec3 } from './types.ts';

export type V3 = [number, number, number];
export const UNITS: readonly Unit[] = ['board', 'motor', 'lid', 'arm', 'pendulum'];

export interface Cut {
  parts: readonly string[];
  /** Outward normal and position: what lies beyond is removed. */
  n: Vec3;
  at: number;
  /** 0 the plane is outside the model, 1 it is in place. */
  k: number;
}
export interface Scene {
  fade: Record<string, number>;
  shift: Record<string, V3>;
  drawn: Record<string, number>;
  lift: Record<Unit, V3>;
  loom: { from: Loom; to: Loom; mix: number; fade: number };
  bench: number;
  cut: Cut | null;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (x: number) => { const t = clamp(x); return t * t * t * (t * (6 * t - 15) + 10); };
const settle = (x: number) => { const t = clamp(x); return 1 - Math.pow(1 - t, 3); };
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const mix3 = (a: Vec3, b: Vec3, k: number): V3 => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
const ZERO: Vec3 = [0, 0, 0];
const LONG = new Set(['coil-red', 'coil-blue', 'coil-green', 'coil-black']);

interface Beat { start: number; length: number }
interface Plan { beats: Beat[]; lift: Beat | null; total: number }
const plans = new Map<Shot, Plan>();

/** When each arrival starts, in seconds. */
export function plan(shot: Shot): Plan {
  const had = plans.get(shot);
  if (had) return had;
  const beats: Beat[] = [];
  let end = 0;
  for (const a of shot.arrive ?? []) {
    const length = a.draw ? (a.parts.some((p) => LONG.has(p)) ? 2.4 : 0.7) : 0.95;
    const last = beats[beats.length - 1];
    const start = !last ? 0 : a.together ? last.start : last.start + last.length * (a.draw ? 0.85 : 0.62);
    beats.push({ start, length });
    end = Math.max(end, start + length);
  }
  const moves = Object.values(shot.lift ?? {}).some((l) => l.from);
  const lift = moves ? { start: end ? end * 0.92 : 0, length: 1.5 } : null;
  const p = { beats, lift, total: Math.max(end, lift ? lift.start + lift.length : 0) };
  plans.set(shot, p);
  return p;
}

export function sceneAt(index: number, seconds: number): Scene {
  const shot = STEPS[index].shot;
  const p = plan(shot);
  const s: Scene = {
    fade: {}, shift: {}, drawn: {},
    lift: { board: [0, 0, 0], motor: [0, 0, 0], lid: [0, 0, 0], arm: [0, 0, 0], pendulum: [0, 0, 0] },
    loom: { from: shot.loom ?? 'none', to: shot.loom ?? 'none', mix: 1, fade: shot.loom && shot.loom !== 'none' ? 1 : 0 },
    bench: shot.bench,
    cut: null,
  };
  for (const id of shot.on) s.fade[id] = 1;
  (shot.arrive ?? []).forEach((a, i) => {
    const t = (seconds - p.beats[i].start) / p.beats[i].length;
    for (const id of a.parts) {
      if (a.draw) {
        s.drawn[id] = smooth(t);
        s.fade[id] = t > 0 ? 1 : 0;
      } else {
        s.fade[id] = clamp(t / 0.22);
        s.shift[id] = mix3(a.from ?? ZERO, ZERO, settle(t));
      }
    }
  });
  const k = p.lift ? smooth((seconds - p.lift.start) / p.lift.length) : 1;
  for (const u of UNITS) {
    const l = shot.lift?.[u];
    if (l) s.lift[u] = mix3(l.from ?? l.to ?? ZERO, l.to ?? ZERO, k);
  }
  if (shot.cut) {
    const { axis, at, keep, parts } = shot.cut;
    const n: Vec3 = axis === 'x' ? [-keep, 0, 0] : [0, -keep, 0];
    s.cut = { parts, n, at: -keep * at, k: 1 };
  }
  return s;
}

/** From whatever is on the stage now to the start of another step. */
export function blend(a: Scene, b: Scene, x: number): Scene {
  const move = smooth(x), out = clamp(x / 0.4), into = clamp((x - 0.45) / 0.45);
  const s: Scene = { fade: {}, shift: {}, drawn: {}, lift: { ...b.lift }, loom: b.loom, bench: mix(a.bench, b.bench, move), cut: null };
  for (const id of new Set([...Object.keys(a.fade), ...Object.keys(b.fade)])) {
    const fa = a.fade[id] ?? 0, fb = b.fade[id] ?? 0;
    s.fade[id] = fb >= fa ? mix(fa, fb, into) : mix(fa, fb, out);
    if (fa > 0 && fb > 0) {
      s.shift[id] = mix3(a.shift[id] ?? ZERO, b.shift[id] ?? ZERO, move);
      s.drawn[id] = mix(a.drawn[id] ?? 1, b.drawn[id] ?? 1, move);
    } else {
      const from = fb > fa ? b : a;
      if (from.shift[id]) s.shift[id] = from.shift[id];
      if (from.drawn[id] !== undefined) s.drawn[id] = from.drawn[id];
    }
  }
  // a unit nobody saw before starts where the next step wants it
  const shared = Object.keys(b.fade).some((id) => (a.fade[id] ?? 0) > 0 && b.fade[id] > 0);
  for (const u of UNITS) s.lift[u] = shared ? mix3(a.lift[u], b.lift[u], move) : x < 0.42 ? [...a.lift[u]] : [...b.lift[u]];
  if (!shared) s.bench = x < 0.42 ? a.bench : b.bench;
  const la = a.loom.mix > 0.5 ? a.loom.to : a.loom.from, lb = b.loom.to;
  if (la !== 'none' && lb !== 'none') s.loom = { from: la, to: lb, mix: la === lb ? 1 : move, fade: Math.min(1, Math.max(a.loom.fade, into)) };
  else if (lb !== 'none') s.loom = { from: lb, to: lb, mix: 1, fade: into };
  else s.loom = { from: la, to: la, mix: 1, fade: a.loom.fade * (1 - out) };
  if (la === 'none' && lb === 'none') s.loom.fade = 0;
  const ca = a.cut, cb = b.cut;
  if (ca && cb && ca.n.join() === cb.n.join()) s.cut = { ...cb, at: mix(ca.at, cb.at, move), k: mix(ca.k, cb.k, move) };
  else if (cb) s.cut = { ...cb, k: into };
  else if (ca) s.cut = { ...ca, k: ca.k * (1 - out) };
  return s;
}

/**
 * The finished rig in motion: the arm turned by hand with the pendulum trailing,
 * or a swing-up that ends balanced. Simple rigid-body physics, not the policy.
 */
export class Toy {
  arm = 0;
  swing = 0;
  private armV = 0;
  private swingV = 0;
  private time = 0;
  private readonly kind: 'sweep' | 'balance';
  constructor(kind: 'sweep' | 'balance') {
    this.kind = kind;
  }

  step(dt: number): void {
    const n = Math.max(1, Math.ceil(dt / 0.002)), h = dt / n;
    for (let i = 0; i < n; i++) {
      this.time += h;
      const g = 9.81 / 0.072, reach = 0.065 / 0.072;
      const th = this.swing, w = this.swingV;
      let a = 0;
      if (this.kind === 'balance') {
        const up = Math.atan2(Math.sin(th - Math.PI), Math.cos(th - Math.PI));
        const energy = 0.5 * w * w - g * (Math.cos(th) + 1);
        if (this.time < 0.6) a = 0;
        else if (Math.abs(up) < 0.42 && Math.abs(w) < 9) a = -520 * up - 46 * w + 16 * this.arm + 17 * this.armV;
        else a = 62 * Math.sign(energy * w * Math.cos(th) || 1) * Math.min(1, Math.abs(energy) / 25) - 26 * this.arm - 2.4 * this.armV;
        a = Math.max(-140, Math.min(140, a));
      } else {
        const target = this.time < 9 ? 1.75 * Math.sin(this.time * 0.9) : 0;
        a = 30 * (target - this.arm) - 11 * this.armV;
      }
      this.armV += a * h;
      this.arm += this.armV * h;
      this.swingV += (-g * Math.sin(th) - reach * a * Math.cos(th) - 0.12 * w) * h;
      this.swing += this.swingV * h;
    }
  }
  get done(): boolean {
    return this.time > (this.kind === 'balance' ? 40 : 16);
  }
  /** Balanced, it stops upright, so that a page left open costs nothing. */
  get holds(): boolean {
    return this.kind === 'balance';
  }
}
