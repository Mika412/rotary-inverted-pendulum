/**
 * The whole build as one run of time. Every part has a pose at every moment,
 * from lying on the bench to its place in the rig, so nothing ever appears or
 * vanishes, and running time backwards takes the rig apart again.
 *
 * Plain maths, no drawing: the tests walk through the same timeline.
 *
 * A pose moves a part from where the finished rig has it ("home", the frame of
 * the model file) to where it is now. World units are millimetres, z up, and
 * the bench top is z = 0.
 */
import { Quaternion, Vector3 } from 'three';

export type P3 = readonly [number, number, number];
export interface Pose { p: Vector3; q: Quaternion }

export const v3 = (a: P3) => new Vector3(a[0], a[1], a[2]);
const DEG = Math.PI / 180;
/** Turns about x, then y, then z, in degrees. */
export function turned(x = 0, y = 0, z = 0): Quaternion {
  const q = (ax: P3, d: number) => new Quaternion().setFromAxisAngle(v3(ax), d * DEG);
  return q([0, 0, 1], z).multiply(q([0, 1, 0], y)).multiply(q([1, 0, 0], x));
}
export const pose = (p: P3 = [0, 0, 0], q = new Quaternion()): Pose => ({ p: v3(p), q: q.clone() });
export const compose = (a: Pose, b: Pose): Pose => ({ p: b.p.clone().applyQuaternion(a.q).add(a.p), q: a.q.clone().multiply(b.q) });
export function inverse(a: Pose): Pose {
  const q = a.q.clone().invert();
  return { p: a.p.clone().negate().applyQuaternion(q), q };
}
export const apply = (a: Pose, x: Vector3) => x.clone().applyQuaternion(a.q).add(a.p);

const clamp = (x: number) => Math.min(1, Math.max(0, x));
export const ease = (x: number) => { const t = clamp(x); return t * t * t * (t * (6 * t - 15) + 10); };
const soft = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };

interface Leg { t0: number; t1: number; parent: string | null; at(u: number): Pose }
interface Ramp { t0: number; t1: number; to: number; from: number }

export interface Move {
  /** What the part belongs to from now on. Default: what it belonged to before. */
  parent?: string | null;
  /** Its pose there. Default: home, its place in the finished rig. */
  to?: Pose;
  /** It comes in from this far off, in a straight line, in the parent's frame. */
  from?: P3;
  /** It first leaves its old place in a straight line, by this much, in world space. */
  out?: P3;
  /** How high it is lifted off before it travels. */
  lift?: number;
  /** Seconds. */
  time?: number;
  /** Starts this long after the clock instead of at it. */
  after?: number;
  /** Points its middle passes through on the way, in world space. */
  via?: P3[];
  /** Share of the way by which it has turned to its new angle. */
  turnBy?: number;
}

/** Which way a rope is held: near its place in the rig, along a path on the bench, or not at all. */
export interface Dress { t0: number; t1: number; a: number; b: number; frame: string | null; shape: 'home' | 'bench'; k: number; wave: number; rise?: number }
export interface Grip { t0: number; t1: number; to: number }
export interface Shot { t: number; view: View; time: number }
export interface View { yaw: number; pitch: number; at: P3; size: number }
export interface Span { id: string; t0: number; t1: number }

export class Timeline {
  clock = 0;
  readonly legs = new Map<string, Leg[]>();
  readonly centres = new Map<string, Vector3>();
  readonly ramps = new Map<string, Ramp[]>();
  readonly dresses = new Map<string, Dress[]>();
  readonly grips = new Map<string, Grip[]>();
  readonly shots: Shot[] = [];
  /** Turns added on top, in the frame of the finished rig: the arm moved by hand, the pendulum swinging. */
  readonly extra = new Map<string, Pose>();
  /** Where loose ends really are. */
  readonly live = new Map<string, Pose>();
  readonly spans: Span[] = [];

  /** A part or a group, and the point of it that travels in a smooth line. */
  add(id: string, centre: P3, parent: string | null = null, at: Pose = pose()): void {
    this.centres.set(id, v3(centre));
    this.legs.set(id, [{ t0: -1e9, t1: -1e9, parent, at: () => at }]);
  }

  step(id: string, body: () => void): void {
    const t0 = this.clock;
    body();
    // a step is over when everything in it has come to rest, the tools too
    for (const all of [this.legs, this.ramps, this.dresses, this.grips]) for (const list of all.values()) this.clock = Math.max(this.clock, list[list.length - 1]?.t1 ?? 0);
    this.spans.push({ id, t0, t1: this.clock });
    this.clock += 0.001;
  }

  wait(s: number): void { this.clock += s; }
  /** Everything in here starts together; the clock goes on when the last one ends. */
  together(...what: (() => void)[]): void {
    const t = this.clock;
    let end = t;
    for (const f of what) { this.clock = t; f(); end = Math.max(end, this.clock); }
    this.clock = end;
  }
  look(view: View, time = 1.1): void { this.shots.push({ t: this.clock, view, time }); }

  private leg(id: string, t: number): Leg {
    const all = this.legs.get(id);
    if (!all) throw new Error(`timeline: no part "${id}"`);
    let lo = 0;
    for (let i = all.length - 1; i > 0; i--) if (all[i].t0 <= t) { lo = i; break; }
    return all[lo];
  }

  /** Pose of a part at a moment. `seen` keeps groups from being worked out twice. */
  at(id: string, t: number, seen?: Map<string, Pose>): Pose {
    const had = seen?.get(id);
    if (had) return had;
    const l = this.leg(id, t), more = this.extra.get(id);
    let own = l.at(l.t1 > l.t0 ? clamp((t - l.t0) / (l.t1 - l.t0)) : 1);
    if (more) own = compose(own, more);
    const out = seen && this.live.get(id) || (l.parent === null ? own : compose(this.at(l.parent, t, seen), own));
    seen?.set(id, out);
    return out;
  }
  parent = (id: string, t: number) => this.leg(id, t).parent;
  /** Is the part, or what it is fixed to, on its way? */
  moving(id: string, t: number): boolean {
    const l = this.leg(id, t);
    return t < l.t1 || (l.parent !== null && this.moving(l.parent, t));
  }

  move(id: string, m: Move = {}): void {
    const t0 = this.clock + (m.after ?? 0), time = m.time ?? 0.8;
    const parent = m.parent === undefined ? this.leg(id, t0).parent : m.parent;
    const frame = parent === null ? pose() : this.at(parent, t0);
    const back = inverse(frame);
    const start = compose(back, this.at(id, t0)), end = m.to ?? pose();
    const c = this.centres.get(id)!;
    const a = apply(start, c), e = apply(end, c);
    const up = new Vector3(0, 0, 1).applyQuaternion(back.q);
    const inn = m.from ? v3(m.from) : new Vector3();
    const near = e.clone().add(inn);
    const lift = m.lift ?? 26, off = m.out ? v3(m.out).applyQuaternion(back.q) : new Vector3();
    const way = [a.clone().add(off), ...(m.via ?? []).map((p) => apply(back, v3(p))), near];
    // One smooth line: it leaves upwards and arrives along the way it goes in.
    const pieces: Vector3[][] = [];
    const slope = (i: number): Vector3 => {
      if (i === 0) return off.lengthSq() > 0 ? off.clone().normalize().multiplyScalar(Math.max(off.length(), lift * 1.6)) : up.clone().multiplyScalar(lift * 2.4);
      if (i === way.length - 1) return inn.lengthSq() > 0 ? inn.clone().normalize().multiplyScalar(-Math.max(inn.length(), lift * 1.6)) : up.clone().multiplyScalar(-lift * 2.0);
      return way[i + 1].clone().sub(way[i - 1]).multiplyScalar(0.5);
    };
    for (let i = 0; i + 1 < way.length; i++) pieces.push([way[i], way[i].clone().addScaledVector(slope(i), 1 / 3), way[i + 1].clone().addScaledVector(slope(i + 1), -1 / 3), way[i + 1]]);
    const line: Vector3[] = [];
    for (const [p0, p1, p2, p3] of pieces) {
      for (let k = line.length ? 1 : 0; k <= 24; k++) {
        const s = k / 24, r = 1 - s;
        line.push(p0.clone().multiplyScalar(r * r * r).addScaledVector(p1, 3 * r * r * s).addScaledVector(p2, 3 * r * s * s).addScaledVector(p3, s * s * s));
      }
    }
    // going in takes its time
    const run = [0];
    for (let i = 1; i < line.length; i++) run.push(run[i - 1] + line[i].distanceTo(line[i - 1]));
    const travel = run[run.length - 1], entry = inn.length(), leave = off.length() * 1.6, total = leave + travel + entry * 2.2;
    const still = total < 1e-6;
    const q0 = start.q.clone(), q1 = end.q.clone();
    const lead = still ? 0 : leave / total, share = still ? 1 : travel / total, by = m.turnBy ?? 0.92;
    const at = (u: number): Pose => {
      const s = ease(u) * total - leave;
      const q = q0.clone().slerp(q1, still ? ease(u) : soft((ease(u) - lead) / Math.max(1e-6, share * by)));
      let x: Vector3;
      if (s < 0) x = a.clone().addScaledVector(off, 1 + s / leave);
      else if (s >= travel) x = near.clone().addScaledVector(inn, -(entry > 0 ? (s - travel) / (entry * 2.2) : 0));
      else {
        let i = 1;
        while (i < run.length - 1 && run[i] < s) i++;
        const d = run[i] - run[i - 1];
        x = line[i - 1].clone().lerp(line[i], d > 0 ? (s - run[i - 1]) / d : 0);
      }
      return { q, p: x.sub(c.clone().applyQuaternion(q)) };
    };
    this.legs.get(id)!.push({ t0, t1: t0 + time, parent, at });
    this.clock = Math.max(this.clock, t0 + time);
  }

  /** Belongs to something else from now on, without moving. */
  fix(id: string, parent: string | null): void {
    const t = this.clock;
    const own = compose(parent === null ? pose() : inverse(this.at(parent, t)), this.at(id, t));
    this.legs.get(id)!.push({ t0: t, t1: t, parent, at: () => own });
  }

  /** Turns on the spot about an axis through its middle, or through `about`, in the parent's frame. */
  spin(id: string, axis: P3, degrees: number, time: number, o: { shift?: P3; about?: P3; wave?: boolean } = {}): void {
    const t0 = this.clock, l = this.leg(id, t0), start = l.parent === null ? this.at(id, t0) : compose(inverse(this.at(l.parent, t0)), this.at(id, t0));
    const c = o.about ? v3(o.about) : apply(start, this.centres.get(id)!), n = v3(axis).normalize(), by = o.shift ? v3(o.shift) : new Vector3();
    const at = (u: number): Pose => {
      const k = o.wave ? Math.sin(u * 2 * Math.PI) * Math.sin(u * Math.PI) ** 0.5 : ease(u);
      const q = new Quaternion().setFromAxisAngle(n, degrees * DEG * k);
      return { q: q.clone().multiply(start.q), p: start.p.clone().sub(c).applyQuaternion(q).add(c).addScaledVector(by, ease(u)) };
    };
    this.legs.get(id)!.push({ t0, t1: t0 + time, parent: l.parent, at });
    this.clock = t0 + time;
  }

  /** A number that changes: how far a wire is bent, how much solder has flowed. */
  ramp(id: string, to: number, time: number, after = 0): void {
    const t0 = this.clock + after, from = this.value(id, t0), all = this.ramps.get(id) ?? [];
    this.ramps.set(id, all);
    all.push({ t0, t1: t0 + time, from, to });
  }
  value(id: string, t: number, start = 0): number {
    const all = this.ramps.get(id);
    if (!all) return start;
    for (let i = all.length - 1; i >= 0; i--) {
      const r = all[i];
      if (t >= r.t0) return r.from + (r.to - r.from) * (r.t1 > r.t0 ? soft((t - r.t0) / (r.t1 - r.t0)) : 1);
    }
    return all[0].from;
  }

  // --- ropes -----------------------------------------------------------------

  /** Lay part of a rope (0 to 1 along it) into its place in `frame`. `wave`: seconds for the place to run along it. `rise`: hold its middle this far above that place, to lower it in from there. */
  dress(rope: string, frame: string | null, o: { a?: number; b?: number; k?: number; time?: number; wave?: number; after?: number; shape?: 'home' | 'bench'; rise?: number } = {}): void {
    const all = this.dresses.get(rope) ?? [];
    this.dresses.set(rope, all);
    const t0 = this.clock + (o.after ?? 0);
    all.push({ t0, t1: t0 + (o.time ?? 0.6), a: o.a ?? 0, b: o.b ?? 1, frame, shape: o.shape ?? 'home', k: o.k ?? 1, wave: o.wave ?? 0, rise: o.rise ?? 0 });
  }
  free(rope: string, a = 0, b = 1, time = 0.25, after = 0): void {
    this.dress(rope, null, { a, b, k: 0, time, after });
  }
  /** Hold an end of a rope (`power-in.a`), or let go of it. */
  grip(end: string, to: 0 | 1, time = 0.2, after = 0): void {
    const all = this.grips.get(end) ?? [];
    this.grips.set(end, all);
    all.push({ t0: this.clock + after, t1: this.clock + after + time, to });
  }
  /** While an end is being picked up: how far that is, 0 to 1. */
  picking(end: string, t: number): number | null {
    const all = this.grips.get(end) ?? [];
    for (let i = all.length - 1; i >= 0; i--) if (t >= all[i].t0) return all[i].to === 1 && t < all[i].t1 ? soft((t - all[i].t0) / (all[i].t1 - all[i].t0)) : null;
    return null;
  }
  held(end: string, t: number): number {
    let v = 1;
    for (const g of this.grips.get(end) ?? []) if (t >= g.t0) v += (g.to - v) * (g.t1 > g.t0 ? soft((t - g.t0) / (g.t1 - g.t0)) : 1);
    return v;
  }
}
