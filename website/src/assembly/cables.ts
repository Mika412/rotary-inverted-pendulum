/**
 * All wires of the rig at a moment: the ropes are simulated, their ends follow
 * the timeline or hang where they fell, and what is fixed to a loose end follows
 * that end. Gives the drawing code one centre line and one direction per point
 * of every wire.
 */
import { Quaternion, Vector3 } from 'three';
import { centreline, even, LOOSE, NODES, SLEEVES, type Build, type Sleeve, type WireFile } from './build.ts';
import { Rope, Ropes } from './rope.ts';
import type { Pose } from './timeline.ts';
import rig from './rig.json' with { type: 'json' };

/** One tube to draw: `n` points as x, y, z, radius, and the direction its section is measured from. */
export interface Strand { id: string; rope: string | null; cover: string; n: number; at: Float32Array; side: Float32Array; ends: [number, number] }

const v = new Vector3(), w = new Vector3();
const soft = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** Directions across a line that turn as little as possible along it, from a given first one. */
function carry(p: Float64Array, n: number, first: Vector3, out: Float64Array): void {
  let tx = p[3] - p[0], ty = p[4] - p[1], tz = p[5] - p[2], l = Math.hypot(tx, ty, tz) || 1;
  tx /= l; ty /= l; tz /= l;
  let k = first.x * tx + first.y * ty + first.z * tz;
  let nx = first.x - k * tx, ny = first.y - k * ty, nz = first.z - k * tz;
  l = Math.hypot(nx, ny, nz);
  if (l < 1e-6) { nx = -ty; ny = tx; nz = 0; l = Math.hypot(nx, ny, nz); if (l < 1e-6) { nx = 1; ny = nz = 0; l = 1; } }
  nx /= l; ny /= l; nz /= l;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let sx = p[3 * b] - p[3 * a], sy = p[3 * b + 1] - p[3 * a + 1], sz = p[3 * b + 2] - p[3 * a + 2];
    l = Math.hypot(sx, sy, sz) || 1;
    sx /= l; sy /= l; sz /= l;
    // turn about the axis that takes the old direction into the new one
    const cx = ty * sz - tz * sy, cy = tz * sx - tx * sz, cz = tx * sy - ty * sx, c = tx * sx + ty * sy + tz * sz, f = 1 / (1 + Math.max(-0.99, c)), d = nx * cx + ny * cy + nz * cz;
    const ax = cy * nz - cz * ny, ay = cz * nx - cx * nz, az = cx * ny - cy * nx;
    nx = nx * c + ax + cx * d * f; ny = ny * c + ay + cy * d * f; nz = nz * c + az + cz * d * f;
    k = nx * sx + ny * sy + nz * sz; nx -= k * sx; ny -= k * sy; nz -= k * sz;
    l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    out[3 * i] = nx; out[3 * i + 1] = ny; out[3 * i + 2] = nz;
    tx = sx; ty = sy; tz = sz;
  }
}

/** Smooth curve through `n` points, read at `m` equal places. */
function finer(x: Float64Array, n: number, m: number, out: Float64Array): void {
  for (let j = 0; j < m; j++) {
    const u = (j * (n - 1)) / (m - 1), i = Math.min(n - 2, Math.floor(u)), t = u - i, t2 = t * t, t3 = t2 * t;
    const a = 0.5 * (-t + 2 * t2 - t3), b = 0.5 * (2 - 5 * t2 + 3 * t3), c = 0.5 * (t + 4 * t2 - 3 * t3), d = 0.5 * (t3 - t2);
    const p = i > 0 ? i - 1 : 0, s = i < n - 2 ? i + 2 : n - 1;
    for (let k = 0; k < 3; k++) out[3 * j + k] = a * x[3 * p + k] + b * x[3 * i + k] + c * x[3 * i + 3 + k] + d * x[3 * s + k];
  }
}

interface Bundle {
  rope: Rope;
  m: number;
  line: Float64Array;
  side: Float64Array;
  homeSide: Float64Array;
  /** Place of every wire across the bundle, in the direction frames of the finished rig. */
  off: Float32Array[];
  roll: Float64Array;
  strands: Strand[];
  tip: { a: { p: Vector3; d: Vector3; n: Vector3 }; b: { p: Vector3; d: Vector3; n: Vector3 } };
}

/** Bare metal at the ends, mm, and its radius. */
const BARE: Record<string, [number, number, number]> = { 'power-switched': [2.2, 3, 0.8], 'power-in': [3, 3, 0.8], 'gnd-board': [2.5, 1.6, 0.3], 'gnd-loop-1': [2.5, 1.4, 0.3], 'gnd-loop-2': [2.5, 1.4, 0.3], encoder: [1.6, 0, 0.3], 'motor-a': [0, 0, 0.3], 'motor-b': [0, 0, 0.3] };

export class Cables {
  private build: Build;
  readonly ropes = new Ropes();
  readonly strands: Strand[] = [];
  private readonly bundles = new Map<string, Bundle>();
  private readonly board: { id: string; home: Float64Array; dir: Vector3; mid: Vector3; main: Strand; core: Strand; done: string }[] = [];
  private readonly sleeves: { s: Sleeve; strand: Strand }[] = [];
  private readonly live = new Map<string, Pose>();
  /** Loose ends being picked up: how far off the planned way they lay, and where they are now. */
  private readonly taken = new Map<string, { off: Vector3; q: Quaternion; now: Pose }>();
  poses = new Map<string, Pose>();
  /** Eased into a stored shape: after time has run backwards or in leaps, the wires lie as they do after doing it by hand. */
  private lead: { to: Record<string, number[]>; t: number; time: number } | null = null;

  constructor(build: Build, file: WireFile) {
    this.build = build;
    for (const id of LOOSE) {
      const list = file.ropes[id], n = NODES[id], m = list[0].at.length / 3;
      const home = centreline(list, n), many = list.length > 1;
      const rope = new Rope(id, home, many ? list[0].r * 1.9 : list[0].r, id === 'encoder' ? 0.3 : id.startsWith('power') ? 0.8 : 0.4);
      // what is fixed to a loose end keeps it off the bench
      rope.b.r = id.startsWith('power') ? 3 : id === 'encoder' ? 7 : id === 'motor-b' ? 1.6 : 0;
      rope.a.r = id === 'motor-a' ? 2.6 : 0;
      this.ropes.all.push(rope);
      const line = new Float64Array(3 * m), homeSide = new Float64Array(3 * m);
      finer(home, n, m, line);
      const d0 = v.set(line[3] - line[0], line[4] - line[1], line[5] - line[2]).normalize();
      carry(line, m, Math.abs(d0.z) < 0.8 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0), homeSide);
      const off = list.map((x) => {
        const o = new Float32Array(3 * m);
        for (let j = 0; j < m; j++) {
          const [t, s, b] = frame(line, homeSide, m, j);
          v.set(x.at[3 * j] / 100 - line[3 * j], x.at[3 * j + 1] / 100 - line[3 * j + 1], x.at[3 * j + 2] / 100 - line[3 * j + 2]);
          o.set([v.dot(t), v.dot(s), v.dot(b)], 3 * j);
        }
        return o;
      });
      const bare = BARE[id], strands: Strand[] = [];
      list.forEach((x, i) => {
        const at = new Float32Array(4 * m), side = new Float32Array(4 * m), name = many ? (id === 'encoder' ? ['enc-vcc', 'enc-gnd', 'enc-scl', 'enc-sda'][i] : `coil-${x.cover.replace('ribbon_', '')}`) : id;
        for (let j = 0; j < m; j++) at[4 * j + 3] = x.r;
        const L = rope.gap * (n - 1), e: [number, number] = [bare[0] / L, 1 - bare[1] / L];
        strands.push({ id: name, rope: id, cover: x.cover, n: m, at, side, ends: e });
        for (const k of [0, 1] as const) if (bare[k]) strands.push({ id: name, rope: id, cover: 'tin', n: m, at: new Float32Array(4 * m).fill(bare[2]), side, ends: k ? [e[1] - 0.004, 1] : [0, e[0] + 0.004] });
      });
      this.strands.push(...strands);
      const at = (i: number) => new Vector3(home[3 * i], home[3 * i + 1], home[3 * i + 2]), s = (j: number) => new Vector3(homeSide[3 * j], homeSide[3 * j + 1], homeSide[3 * j + 2]);
      this.bundles.set(id, {
        rope, m, line, side: new Float64Array(3 * m), homeSide, off, roll: new Float64Array(n), strands,
        tip: { a: { p: at(0), d: at(1).sub(at(0)).normalize(), n: s(0) }, b: { p: at(n - 1), d: at(n - 2).sub(at(n - 1)).normalize(), n: s(m - 1) } },
      });
    }
    for (const [id, x] of Object.entries(file.board)) {
      const m = x.at.length / 3, home = even(new Float64Array(x.at.map((c) => c / 100)), m), k = 3 * Math.floor(m / 2);
      const make = (cover: string, r: number, ends: [number, number]): Strand => {
        const at = new Float32Array(4 * m), side = new Float32Array(4 * m);
        for (let j = 0; j < m; j++) at[4 * j + 3] = r;
        return { id, rope: null, cover, n: m, at, side, ends };
      };
      let L = 0;
      for (let j = 1; j < m; j++) L += Math.hypot(home[3 * j] - home[3 * j - 3], home[3 * j + 1] - home[3 * j - 2], home[3 * j + 2] - home[3 * j - 1]);
      const main = make(x.cover, x.r, [x.bare / L, 1 - x.bare / L]), core = make('tin', x.core, [0, 1]);
      this.board.push({ id, home, dir: new Vector3(home[3 * m - 3] - home[0], home[3 * m - 2] - home[1], 0).normalize(), mid: new Vector3(home[k], home[k + 1], home[k + 2]), main, core, done: '' });
      this.strands.push(main, core);
    }
    for (const s of SLEEVES) {
      const n = 24, strand: Strand = { id: s.id, rope: null, cover: s.cover, n, at: new Float32Array(4 * n), side: new Float32Array(4 * n), ends: [0, 1] };
      this.sleeves.push({ s, strand });
      this.strands.push(strand);
    }
  }

  setBuild(b: Build): void { this.build = b; }

  leadTo(stored: Record<string, number[]> | null, time = 0.5): void { this.lead = stored && { to: stored, t: 0, time }; }
  get led(): boolean { return this.lead !== null; }

  /** Where each rope is drawn to at a moment, and where its ends are held. */
  private aims(t: number): void {
    const T = this.build.time;
    for (const { rope, tip } of this.bundles.values()) {
      const list = T.dresses.get(rope.id) ?? [], { n, aim, pull, laid, home } = rope, flat = this.build.bench.get(rope.id);
      pull.fill(0);
      laid.fill(0);
      for (const d of list) {
        if (t < d.t0) continue;
        const o = d.frame === null ? null : this.poses.get(d.frame) ?? T.at(d.frame, t, this.poses), src = d.shape === 'bench' ? flat : home;
        for (let i = 0; i < n; i++) {
          const u = i / (n - 1);
          if (u < d.a - 1e-9 || u > d.b + 1e-9) continue;
          const f = d.b > d.a ? (u - d.a) / (d.b - d.a) : 0, late = d.wave >= 0 ? d.wave * f : -d.wave * (1 - f);
          const x = d.t1 > d.t0 ? soft((t - d.t0 - late) / (d.t1 - d.t0)) : 1;
          if (x <= 0) continue;
          if (d.k > 0 && src) {
            v.set(src[3 * i], src[3 * i + 1], src[3 * i + 2]);
            if (d.rise) v.z += d.rise * Math.min(1, 3 * f, 3 * (1 - f));
            if (d.shape === 'home' && o) v.applyQuaternion(o.q).add(o.p);
            const y = pull[i] > 0.01 ? x : 1;
            aim[3 * i] += (v.x - aim[3 * i]) * y; aim[3 * i + 1] += (v.y - aim[3 * i + 1]) * y; aim[3 * i + 2] += (v.z - aim[3 * i + 2]) * y;
          }
          pull[i] += (d.k - pull[i]) * x;
          laid[i] = d.shape === 'home' && d.k > 0.9 && !d.rise && x > 0.995 ? 1 : 0;
        }
      }
      for (const e of ['a', 'b'] as const) {
        const end = `${rope.id}.${e}`, o = T.at(end, t, this.poses), to = e === 'a' ? rope.a : rope.b;
        to.p.copy(tip[e].p).applyQuaternion(o.q).add(o.p);
        to.d.copy(tip[e].d).applyQuaternion(o.q);
        to.hold = T.held(end, t);
        const u = T.picking(end, t), lay = this.live.get(end);
        if (u === null) { this.taken.delete(end); continue; }
        if (!this.taken.has(end) && lay) {
          const was = tip[e].p.clone().applyQuaternion(lay.q).add(lay.p);
          this.taken.set(end, { off: was.clone().sub(to.p), q: lay.q.clone(), now: lay });
          rope.take(e, was);
        }
        const had = this.taken.get(end);
        to.hold = 1;
        if (!had) continue;
        const q = o.q.clone().slerp(had.q, 1 - u);
        to.p.addScaledVector(had.off, 1 - u);
        to.p.z += 15 * Math.sin(Math.PI * u);                // lifted off before it is turned
        to.d.copy(tip[e].d).applyQuaternion(q);
        had.now = { q, p: to.p.clone().sub(tip[e].p.clone().applyQuaternion(q)) };
      }
    }
  }

  /** Jump: everything at rest where it is drawn to, or in a stored shape. */
  reset(t: number, stored?: Record<string, number[]>): void {
    this.lead = null;
    this.build.time.live.clear();
    this.live.clear();
    this.taken.clear();
    this.poses = new Map();
    this.aims(t);
    for (const { rope, roll } of this.bundles.values()) {
      roll.fill(NaN);
      const s = stored?.[rope.id];
      if (s) { rope.reset(); for (let i = 0; i < s.length; i++) rope.x[i] = rope.was[i] = s[i] / 100; }
      else {
        // no stored shape: a straight run between the ends, for the physics to sort out
        for (let i = 0; i < rope.n; i++) if (rope.pull[i] < 0.02) for (let k = 0; k < 3; k++) rope.aim[3 * i + k] = [rope.a.p, rope.b.p][i * 2 < rope.n ? 0 : 1].getComponent(k) + [rope.a.d, rope.b.d][i * 2 < rope.n ? 0 : 1].getComponent(k) * rope.gap * (i * 2 < rope.n ? i : rope.n - 1 - i);
        rope.reset();
      }
    }
    this.after(t);
    this.ropes.solids(this.build.blocks.filter((b) => t >= (b.since ?? -1)), (id) => this.poses.get(id) ?? this.build.time.at(id, t, this.poses), true);
  }
  store(): Record<string, number[]> {
    return Object.fromEntries([...this.bundles.values()].map(({ rope }) => [rope.id, Array.from(rope.x, (x) => Math.round(x * 100))]));
  }

  step(t: number, dt: number): void {
    const T = this.build.time;
    T.live.clear();
    this.poses = new Map();
    this.aims(t);
    const ring = T.value('ring:encoder', t), at = ring > 0.01 ? T.at('ring', t, this.poses) : null;
    this.ropes.ring = at ? { rope: 'encoder', p: at.p, k: ring, z: at.p.z + rig.mm.seam + 1 } : null;
    this.ropes.solids(this.build.blocks.filter((b) => t >= (b.since ?? -1)), (id) => this.poses.get(id) ?? T.at(id, t, this.poses));
    this.ropes.step(dt, Math.max(2, Math.round(dt * 600)));
    if (this.lead) {
      const l = this.lead, left = 1 - soft(l.t);
      l.t += dt / l.time;
      const k = l.t >= 1 ? 1 : 1 - (1 - soft(l.t)) / left;
      for (const { x, was, id } of this.ropes.all) {
        const s = l.to[id];
        for (let i = 0; i < x.length; i++) was[i] = x[i] += (s[i] / 100 - x[i]) * k;
      }
      if (l.t >= 1) this.lead = null;
    }
    this.after(t);
  }

  /** Is anything still swinging? */
  get speed(): number {
    let s = 0;
    for (const r of this.ropes.all) for (let i = 0; i < 3 * r.n; i++) s = Math.max(s, Math.abs(r.x[i] - r.was[i]));
    return s * 600;
  }

  /** Loose ends carry what is fixed to them; then the poses of all parts are settled. */
  private after(t: number): void {
    const T = this.build.time;
    for (const { rope, tip } of this.bundles.values()) {
      for (const e of ['a', 'b'] as const) {
        const to = e === 'a' ? rope.a : rope.b, end = `${rope.id}.${e}`;
        const hand = this.taken.get(end);
        if (hand) { this.live.set(end, hand.now); T.live.set(end, hand.now); continue; }
        if (to.hold > 0.999) { this.live.delete(end); continue; }
        const goal = T.at(end, t, this.poses), had = this.live.get(end) ?? goal;
        const i = e === 'a' ? 0 : rope.n - 1, j = e === 'a' ? 2 : rope.n - 3;
        v.set(rope.x[3 * j] - rope.x[3 * i], rope.x[3 * j + 1] - rope.x[3 * i + 1], rope.x[3 * j + 2] - rope.x[3 * i + 2]).normalize();
        w.copy(tip[e].d).applyQuaternion(had.q);
        const now = new Quaternion().setFromUnitVectors(w, v).multiply(had.q).slerp(goal.q, to.hold ** 3).normalize();
        const p = new Vector3(rope.x[3 * i], rope.x[3 * i + 1], rope.x[3 * i + 2]).sub(w.copy(tip[e].p).applyQuaternion(now));
        const out = { p, q: now };
        this.live.set(end, out);
        T.live.set(end, out);
      }
    }
    if (T.live.size) {
      const T2 = new Map<string, Pose>();
      for (const [k, o] of T.live) T2.set(k, o);
      this.poses = T2;
    }
  }

  pose = (id: string, t: number): Pose => this.build.time.at(id, t, this.poses);

  /** Fill in the centre lines. */
  draw(t: number): void {
    const T = this.build.time;
    for (const b of this.bundles.values()) {
      const { rope, m, line, side, off } = b, n = rope.n;
      finer(rope.x, n, m, line);
      const a = this.pose(`${rope.id}.a`, t);
      carry(line, m, v.copy(b.tip.a.n).applyQuaternion(a.q), side);
      const many = off.length > 1;
      if (many) this.untwist(b, t);
      off.forEach((o, i) => {
        const list = b.strands.filter((s) => s.rope === rope.id && s.at.length === 4 * m), per = list.length / off.length;
        for (let k = 0; k < per; k++) {
          const s = list[i * per + k];
          for (let j = 0; j < m; j++) {
            const [T_, S, B] = frame(line, side, m, j);
            s.at[4 * j] = line[3 * j] + T_.x * o[3 * j] + S.x * o[3 * j + 1] + B.x * o[3 * j + 2];
            s.at[4 * j + 1] = line[3 * j + 1] + T_.y * o[3 * j] + S.y * o[3 * j + 1] + B.y * o[3 * j + 2];
            s.at[4 * j + 2] = line[3 * j + 2] + T_.z * o[3 * j] + S.z * o[3 * j + 1] + B.z * o[3 * j + 2];
            s.side[4 * j] = S.x; s.side[4 * j + 1] = S.y; s.side[4 * j + 2] = S.z;
          }
        }
      });
    }
    for (const x of this.board) {
      const o = this.pose(x.id, t), bend = T.value(`bend:${x.id}`, t), key = `${bend},${o.p.x},${o.p.y},${o.p.z},${o.q.x},${o.q.y},${o.q.z},${o.q.w}`;
      if (key === x.done) continue;
      x.done = key;
      const m = x.home.length / 3, p = new Float64Array(3 * m), h = x.home, mid = Math.floor(m / 2);
      const walk = (from: number, to: number, by: 1 | -1) => {
        for (let i = from; i !== to; i += by) {
          const j = i + by;
          v.set(h[3 * j] - h[3 * i], h[3 * j + 1] - h[3 * i + 1], h[3 * j + 2] - h[3 * i + 2]);
          const l = v.length();
          v.divideScalar(l).lerp(w.copy(x.dir).multiplyScalar(by), 1 - bend).normalize().multiplyScalar(l);
          p[3 * j] = p[3 * i] + v.x; p[3 * j + 1] = p[3 * i + 1] + v.y; p[3 * j + 2] = p[3 * i + 2] + v.z;
        }
      };
      p.set([x.mid.x, x.mid.y, x.mid.z], 3 * mid);
      walk(mid, m - 1, 1);
      walk(mid, 0, -1);
      for (let i = 0; i < m; i++) { v.set(p[3 * i], p[3 * i + 1], p[3 * i + 2]).applyQuaternion(o.q).add(o.p); p.set([v.x, v.y, v.z], 3 * i); }
      const s = new Float64Array(3 * m);
      carry(p, m, v.set(0, 0, 1).applyQuaternion(o.q), s);
      for (const y of [x.main, x.core]) for (let i = 0; i < m; i++) for (let k = 0; k < 3; k++) { y.at[4 * i + k] = p[3 * i + k]; y.side[4 * i + k] = s[3 * i + k]; }
    }
    for (const { s, strand } of this.sleeves) this.sleeve(s, strand, t);
  }

  /** Heat shrink: a loose tube on the bench, then round the wire, then tight on the joint. */
  private sleeve(s: Sleeve, y: Strand, t: number): void {
    const T = this.build.time, n = y.n, o = this.pose(s.id, t), on = T.value(`on:${s.id}`, t), over = T.value(`over:${s.id}`, t), tight = T.value(`shrink:${s.id}`, t);
    const p = new Float64Array(3 * n), list = s.ropes.map((id) => this.bundles.get(id)!.rope);
    const start = (-s.length - 6) * (1 - on) + s.away * (on - over);
    for (let i = 0; i < n; i++) {
      const d = (i / (n - 1)) * s.length;
      if (on <= 0) v.set(d, 0, 0).applyQuaternion(o.q).add(o.p);
      else {
        v.set(0, 0, 0);
        for (const r of list) {
          const u = (start + d) / r.gap, j = Math.max(0, Math.min(r.n - 2, Math.floor(u))), f = u - j;
          for (let k = 0; k < 3; k++) v.setComponent(k, v.getComponent(k) + (r.x[3 * j + k] + (r.x[3 * j + 3 + k] - r.x[3 * j + k]) * f) / list.length);
        }
      }
      p.set([v.x, v.y, v.z], 3 * i);
      let k = 1;
      while (k < s.stops.length - 1 && s.stops[k][0] < d) k++;
      const [a, ra] = s.stops[k - 1], [b, rb] = s.stops[k], x = Math.min(1, Math.max(0, (d - a) / (b - a)));
      y.at[4 * i + 3] = s.loose + (ra + (rb - ra) * x - s.loose) * tight;
    }
    const side = new Float64Array(3 * n);
    carry(p, n, v.set(0, 0, 1), side);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { y.at[4 * i + k] = p[3 * i + k]; y.side[4 * i + k] = side[3 * i + k]; }
  }

  /** Turn the bundle about its own line so that its wires arrive in the right holes. */
  private untwist(b: Bundle, t: number): void {
    const { rope, m, line, side, homeSide, roll } = b, n = rope.n, T = this.build.time;
    const err = new Float64Array(n), weight = new Float64Array(n);
    const list = T.dresses.get(rope.id) ?? [];
    let last = 0;
    for (let i = 0; i < n; i++) {
      const j = Math.round((i * (m - 1)) / (n - 1));
      let o: Pose | null = null, k = 0;
      if (i < 2 || i > n - 3) { const e = i < 2 ? 'a' : 'b'; o = this.pose(`${rope.id}.${e}`, t); k = 4 * Math.max(0.02, (e === 'a' ? rope.a : rope.b).hold); }
      else if (rope.pull[i] > 0.3) {
        for (const d of list) if (d.frame !== null && d.k > 0.3 && t >= d.t0 && i / (n - 1) >= d.a && i / (n - 1) <= d.b) o = this.pose(d.frame, t);
        k = rope.pull[i];
      }
      if (!o) continue;
      const [tan, s, bi] = frame(line, side, m, j);
      v.set(homeSide[3 * j], homeSide[3 * j + 1], homeSide[3 * j + 2]).applyQuaternion(o.q);
      v.addScaledVector(tan, -v.dot(tan));
      let e = Math.atan2(v.dot(bi), v.dot(s));
      const near = Number.isNaN(roll[i]) ? last : roll[i];
      e += 2 * Math.PI * Math.round((near - e) / (2 * Math.PI));
      err[i] = e;
      weight[i] = k;
      last = e;
    }
    // smooth between the places where it is given (tridiagonal system)
    const c = new Float64Array(n), d = new Float64Array(n), s = 6;
    for (let i = 0; i < n; i++) {
      const lo = i > 0 ? s : 0, hi = i < n - 1 ? s : 0, diag = weight[i] + lo + hi + 1e-9, x = diag - lo * (i > 0 ? c[i - 1] : 0);
      c[i] = hi / x;
      d[i] = (weight[i] * err[i] + lo * (i > 0 ? d[i - 1] : 0)) / x;
    }
    for (let i = n - 1; i >= 0; i--) roll[i] = d[i] + (i < n - 1 ? c[i] * roll[i + 1] : 0);
    for (let j = 0; j < m; j++) {
      const u = (j * (n - 1)) / (m - 1), i = Math.min(n - 2, Math.floor(u)), a = roll[i] + (roll[i + 1] - roll[i]) * (u - i);
      const [, S, B] = frame(line, side, m, j), co = Math.cos(a), si = Math.sin(a);
      side[3 * j] = S.x * co + B.x * si; side[3 * j + 1] = S.y * co + B.y * si; side[3 * j + 2] = S.z * co + B.z * si;
    }
  }
}

const f1 = new Vector3(), f2 = new Vector3(), f3 = new Vector3();
/** Along, across and the third direction at point j. The vectors are reused. */
function frame(p: Float64Array, s: Float64Array, n: number, j: number): [Vector3, Vector3, Vector3] {
  const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1);
  f1.set(p[3 * b] - p[3 * a], p[3 * b + 1] - p[3 * a + 1], p[3 * b + 2] - p[3 * a + 2]).normalize();
  f2.set(s[3 * j], s[3 * j + 1], s[3 * j + 2]);
  f3.crossVectors(f1, f2);
  return [f1, f2, f3];
}
