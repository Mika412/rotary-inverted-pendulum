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
  /** How high it is lifted off before it travels. */
  lift?: number;
  /** Seconds. */
  time?: number;
}

/** Part of a rope (a to b along it) drawn towards its place in `frame`, moved up or down by `rise`, as strongly as `k`. */
export interface Dress { t0: number; t1: number; a: number; b: number; frame: string; k: number; rise: number }
export interface Shot { t: number; view: View; time: number }
export interface View { yaw: number; pitch: number; at: P3; size: number }
export interface Span { id: string; t0: number; t1: number }

export class Timeline {
  clock = 0;
  readonly legs = new Map<string, Leg[]>();
  readonly centres = new Map<string, Vector3>();
  readonly ramps = new Map<string, Ramp[]>();
  readonly dresses = new Map<string, Dress[]>();
  readonly shots: Shot[] = [];
  /** Turns added on top, in the frame of the finished rig: the arm moved by hand, the pendulum swinging. */
  readonly extra = new Map<string, Pose>();
  readonly spans: Span[] = [];

  /** A part or a group, and the point of it that travels in a smooth line. */
  add(id: string, centre: P3, parent: string | null = null, at: Pose = pose()): void {
    this.centres.set(id, v3(centre));
    this.legs.set(id, [{ t0: -1e9, t1: -1e9, parent, at: () => at }]);
  }

  step(id: string, body: () => void): void {
    const t0 = this.clock;
    body();
    // a step is over when everything in it has come to rest
    for (const all of [this.legs, this.ramps, this.dresses]) for (const list of all.values()) this.clock = Math.max(this.clock, list[list.length - 1]?.t1 ?? 0);
    this.spans.push({ id, t0, t1: this.clock });
    this.clock += 0.001;
  }

  wait(s: number): void { this.clock += s; }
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
    const out = l.parent === null ? own : compose(this.at(l.parent, t, seen), own);
    seen?.set(id, out);
    return out;
  }
  /** Is the part, or what it is fixed to, on its way? */
  moving(id: string, t: number): boolean {
    const l = this.leg(id, t);
    return t < l.t1 || (l.parent !== null && this.moving(l.parent, t));
  }

  move(id: string, m: Move = {}): void {
    const t0 = this.clock, time = m.time ?? 0.8;
    const parent = m.parent === undefined ? this.leg(id, t0).parent : m.parent;
    const frame = parent === null ? pose() : this.at(parent, t0);
    const back = inverse(frame);
    const start = compose(back, this.at(id, t0)), end = m.to ?? pose();
    const c = this.centres.get(id)!;
    const a = apply(start, c), e = apply(end, c);
    const up = new Vector3(0, 0, 1).applyQuaternion(back.q);
    const inn = m.from ? v3(m.from) : new Vector3();
    const near = e.clone().add(inn);
    const lift = m.lift ?? 26;
    // One smooth line: it leaves upwards and arrives along the way it goes in.
    const leave = up.clone().multiplyScalar(lift * 2.4);
    const arrive = inn.lengthSq() > 0 ? inn.clone().normalize().multiplyScalar(-Math.max(inn.length(), lift * 1.6)) : up.clone().multiplyScalar(-lift * 2.0);
    const p1 = a.clone().addScaledVector(leave, 1 / 3), p2 = near.clone().addScaledVector(arrive, -1 / 3);
    const line: Vector3[] = [];
    for (let k = 0; k <= 24; k++) {
      const s = k / 24, r = 1 - s;
      line.push(a.clone().multiplyScalar(r * r * r).addScaledVector(p1, 3 * r * r * s).addScaledVector(p2, 3 * r * s * s).addScaledVector(near, s * s * s));
    }
    // going in takes its time
    const run = [0];
    for (let i = 1; i < line.length; i++) run.push(run[i - 1] + line[i].distanceTo(line[i - 1]));
    const travel = run[run.length - 1], entry = inn.length(), total = travel + entry * 2.2;
    const still = total < 1e-6;
    const q0 = start.q.clone(), q1 = end.q.clone();
    // it has turned to its new angle shortly before it arrives
    const share = still ? 1 : travel / total;
    const at = (u: number): Pose => {
      const s = ease(u) * total;
      const q = q0.clone().slerp(q1, still ? ease(u) : soft(ease(u) / Math.max(1e-6, share * 0.92)));
      let x: Vector3;
      if (s >= travel) x = near.clone().addScaledVector(inn, -(entry > 0 ? (s - travel) / (entry * 2.2) : 0));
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

  /** One smooth line through a few poses, in the new parent's frame, with a slow start and a slow end. */
  path(id: string, keys: Pose[], o: { parent?: string | null; time?: number } = {}): void {
    const t0 = this.clock, time = o.time ?? 1, parent = o.parent === undefined ? this.leg(id, t0).parent : o.parent;
    const c = this.centres.get(id)!, all = [compose(parent === null ? pose() : inverse(this.at(parent, t0)), this.at(id, t0)), ...keys];
    const p = all.map((k) => apply(k, c)), n = p.length - 1, far = p.slice(1).map((x, i) => Math.max(1e-3, x.distanceTo(p[i])));
    const slope = p.map((x, i) => (i === 0 || i === n ? new Vector3() : p[i + 1].clone().sub(x).multiplyScalar(far[i - 1] / far[i]).add(x.clone().sub(p[i - 1]).multiplyScalar(far[i] / far[i - 1])).divideScalar(far[i - 1] + far[i])));
    for (const [i, j] of [[0, 1], [n, n - 1]]) slope[i] = p[Math.max(i, j)].clone().sub(p[Math.min(i, j)]).multiplyScalar(1.5 / far[Math.min(i, j)]).addScaledVector(slope[j], n > 1 ? -0.5 : -1 / 3);
    const point = (i: number, s: number) => {
      const s2 = s * s, s3 = s2 * s;
      return p[i].clone().multiplyScalar(2 * s3 - 3 * s2 + 1).addScaledVector(slope[i], (s3 - 2 * s2 + s) * far[i]).addScaledVector(p[i + 1], 3 * s2 - 2 * s3).addScaledVector(slope[i + 1], (s3 - s2) * far[i]);
    };
    const N = 40, run = [0];
    let was = p[0];
    for (let i = 0; i < n; i++) for (let k = 1; k <= N; k++) { const x = point(i, k / N); run.push(run[run.length - 1] + x.distanceTo(was)); was = x; }
    const total = run[run.length - 1];
    // turning follows the way, without a jerk where one piece ends and the next begins
    const at = (u: number): Pose => {
      const s = ease(u) * total;
      let k = 1;
      while (k < run.length - 1 && run[k] < s) k++;
      const w = (k - 1 + (s - run[k - 1]) / (run[k] - run[k - 1] || 1)) / N, i = Math.min(n - 1, Math.floor(w)), f = clamp(w - i);
      const q = all[i].q.clone().slerp(all[i + 1].q, f);
      return { q, p: point(i, f).sub(c.clone().applyQuaternion(q)) };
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
  spin(id: string, axis: P3, degrees: number, time: number, o: { shift?: P3; about?: P3 } = {}): void {
    const t0 = this.clock, l = this.leg(id, t0), start = l.parent === null ? this.at(id, t0) : compose(inverse(this.at(l.parent, t0)), this.at(id, t0));
    const c = o.about ? v3(o.about) : apply(start, this.centres.get(id)!), n = v3(axis).normalize(), by = o.shift ? v3(o.shift) : new Vector3();
    const at = (u: number): Pose => {
      const q = new Quaternion().setFromAxisAngle(n, degrees * DEG * ease(u));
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

  /** Lay part of a rope (0 to 1 along it) into its place in `frame`. `rise`: that much above that place, or below it if negative. */
  dress(rope: string, frame: string, o: { a?: number; b?: number; k?: number; time?: number; after?: number; rise?: number } = {}): void {
    const all = this.dresses.get(rope) ?? [];
    this.dresses.set(rope, all);
    const t0 = this.clock + (o.after ?? 0);
    all.push({ t0, t1: t0 + (o.time ?? 0.6), a: o.a ?? 0, b: o.b ?? 1, frame, k: o.k ?? 1, rise: o.rise ?? 0 });
  }
}
