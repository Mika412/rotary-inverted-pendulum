/**
 * All wires of the rig at a moment: the ropes take their stored shape, and where
 * their ends are and what draws them to a place come from the timeline. Gives the
 * drawing code one centre line and one direction per point of every wire.
 */
import { Vector3 } from 'three';
import { centreline, even, LOOSE, NODES, SLEEVES, type Build, type Sleeve, type WireFile } from './build.ts';
import type { Pose } from './timeline.ts';

/** One tube to draw: `n` points as x, y, z, radius, and the direction its section is measured from. */
export interface Strand { id: string; rope: string | null; cover: string; n: number; at: Float32Array; side: Float32Array; ends: [number, number] }

/** Shapes of the wires worked out beforehand, hundredths of a millimetre: over time, and for the finished rig over the angle of its arm. */
/** motion.json. `of`: the fingerprint of the story it was made for. */
export interface Motion { of: string; ropes: Record<string, { t: number[]; x: number[][] }>; swing: { angle: number[]; x: number[][] } }

const v = new Vector3(), w = new Vector3();
/** The stored shape at k, smoothly between the two next to it. */
function shapeAt(keys: number[], shapes: number[][], k: number, out: Float64Array): void {
  const n = keys.length;
  let lo = 0, hi = n - 1;
  if (k <= keys[0]) hi = 0;
  else if (k >= keys[hi]) lo = hi;
  else while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m] <= k) lo = m; else hi = m; }
  const f = hi > lo ? (k - keys[lo]) / (keys[hi] - keys[lo]) : 0, a = shapes[lo], b = shapes[hi];
  for (let i = 0; i < out.length; i++) out[i] = (a[i] + (b[i] - a[i]) * f) / 100;
}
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

/**
 * Four twisted wires, as they are while nothing presses them flat: the same turns
 * as in the finished rig, carried on at an even pitch through the stretch that lies
 * side by side in the groove of the arm. `own` tells where they fan out to their holes.
 */
function evenTwist(home: Float32Array[], m: number): { off: Float32Array[]; own: Float32Array } {
  const turn = new Float64Array(m).fill(NaN), good: number[] = [];
  // measured from their own middle
  const across = (j: number) => {
    let y = 0, z = 0;
    for (const o of home) { y += o[3 * j + 1] / home.length; z += o[3 * j + 2] / home.length; }
    return home.map((o) => [o[3 * j + 1] - y, o[3 * j + 2] - z]);
  };
  const wide = (j: number) => Math.max(...across(j).map(([y, z]) => Math.hypot(y, z)));
  let was = 0;
  for (let j = 0; j < m; j++) {
    const at = across(j);
    if (at.some(([y, z]) => { const r = Math.hypot(y, z); return r < 0.4 || r > 0.5; })) continue;
    let c = 0, s = 0;
    at.forEach(([y, z], k) => { const a = Math.atan2(z, y) - (k * Math.PI) / 2; c += Math.cos(a); s += Math.sin(a); });
    let a = Math.atan2(s, c);
    const guess = good.length > 1 ? was + ((was - turn[good[0]]) / (good[good.length - 1] - good[0])) * (j - good[good.length - 1]) : was;
    a += 2 * Math.PI * Math.round((guess - a) / (2 * Math.PI));
    turn[j] = was = a;
    good.push(j);
  }
  const i0 = good[0], i1 = good[good.length - 1], pitch = (turn[i1] - turn[i0]) / (i1 - i0);
  const own = new Float32Array(m);
  let first = 0, last = m - 1;
  while (first < i0 && wide(first) > 1) first++;
  while (last > i1 && wide(last) > 1.2) last--;
  // it ends the way the wires part
  let c = 0, s = 0;
  across(last + 4).forEach(([y, z], k) => { const a = Math.atan2(z, y) - (k * Math.PI) / 2; c += Math.cos(a); s += Math.sin(a); });
  const free = turn[i1] + pitch * (last - i1), end = free + Math.atan2(Math.sin(Math.atan2(s, c) - free), Math.cos(Math.atan2(s, c) - free));
  for (let j = 0, k = 0; j < m; j++) {
    if (j < i0) turn[j] = turn[i0] + pitch * (j - i0);
    else if (j > i1) turn[j] = turn[i1] + ((end - turn[i1]) / (last - i1)) * (j - i1);
    else if (Number.isNaN(turn[j])) {
      while (good[k + 1] < j) k++;
      turn[j] = turn[good[k]] + ((turn[good[k + 1]] - turn[good[k]]) * (j - good[k])) / (good[k + 1] - good[k]);
    }
    own[j] = Math.max(1 - soft((j - first) / 8), soft((j - last + 8) / 8));
  }
  const off = home.map((_, k) => {
    const o = new Float32Array(3 * m);
    for (let j = 0; j < m; j++) { const a = turn[j] + (k * Math.PI) / 2; o[3 * j + 1] = 0.45 * Math.cos(a); o[3 * j + 2] = 0.45 * Math.sin(a); }
    return o;
  });
  return { off, own };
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

/** One wire, or several that run together, as a line of points along its middle. */
export class Rope {
  readonly id: string;
  /** Its line in the finished rig. */
  readonly home: Float64Array;
  readonly r: number;
  readonly n: number;
  /** Length of one link. */
  readonly gap: number;
  /** Where the points are now. */
  readonly x: Float64Array;
  /** Where each point is drawn to, and how strongly (0 free, 1 fixed there). */
  readonly aim: Float64Array;
  readonly pull: Float64Array;

  constructor(id: string, home: Float64Array, r: number) {
    this.id = id;
    this.home = home;
    this.r = r;
    this.n = home.length / 3;
    this.x = home.slice();
    this.aim = home.slice();
    this.pull = new Float64Array(this.n);
    let L = 0;
    for (let i = 1; i < this.n; i++) L += Math.hypot(home[3 * i] - home[3 * i - 3], home[3 * i + 1] - home[3 * i - 2], home[3 * i + 2] - home[3 * i - 1]);
    this.gap = L / (this.n - 1);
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
  /** The same for a cable that nothing presses flat. */
  loose: { off: Float32Array[]; own: Float32Array } | null;
  roll: Float64Array;
  strands: Strand[];
  tip: { a: { n: Vector3 }; b: { n: Vector3 } };
}

/** Bare metal at the ends, mm, and its radius. */
const BARE: Record<string, [number, number, number]> = { 'power-switched': [2.2, 3, 0.8], 'power-in': [3, 3, 0.8], 'gnd-board': [2.5, 1.6, 0.3], 'gnd-loop-1': [2.5, 1.4, 0.3], 'gnd-loop-2': [2.5, 1.4, 0.3], encoder: [1.6, 0, 0.3], 'motor-a': [0, 0, 0.3], 'motor-b': [0, 0, 0.3] };

export class Cables {
  private build: Build;
  readonly ropes: Rope[] = [];
  readonly strands: Strand[] = [];
  private readonly bundles = new Map<string, Bundle>();
  private readonly board: { id: string; home: Float64Array; dir: Vector3; mid: Vector3; main: Strand; core: Strand; done: string }[] = [];
  private readonly sleeves: { s: Sleeve; strand: Strand }[] = [];
  poses = new Map<string, Pose>();

  private readonly motion?: Motion;

  constructor(build: Build, file: WireFile, motion?: Motion) {
    this.build = build;
    this.motion = motion;
    for (const id of LOOSE) {
      const list = file.ropes[id], n = NODES[id], m = list[0].at.length / 3;
      const home = centreline(list, n), many = list.length > 1;
      const rope = new Rope(id, home, many ? list[0].r * 1.9 : list[0].r);
      this.ropes.push(rope);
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
      const s = (j: number) => new Vector3(homeSide[3 * j], homeSide[3 * j + 1], homeSide[3 * j + 2]);
      this.bundles.set(id, {
        rope, m, line, side: new Float64Array(3 * m), homeSide, off, loose: id === 'encoder' ? evenTwist(off, m) : null, roll: new Float64Array(n), strands,
        tip: { a: { n: s(0) }, b: { n: s(m - 1) } },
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

  /** Where each rope is drawn to at a moment. */
  private aims(t: number): void {
    const T = this.build.time;
    for (const { id, n, aim, pull, home } of this.ropes) {
      pull.fill(0);
      for (const d of T.dresses.get(id) ?? []) {
        if (t < d.t0) continue;
        const o = this.poses.get(d.frame) ?? T.at(d.frame, t, this.poses), x = d.t1 > d.t0 ? soft((t - d.t0) / (d.t1 - d.t0)) : 1;
        if (x <= 0) continue;
        for (let i = 0; i < n; i++) {
          const u = i / (n - 1);
          if (u < d.a - 1e-9 || u > d.b + 1e-9) continue;
          if (d.k > 0) {
            v.set(home[3 * i], home[3 * i + 1], home[3 * i + 2]);
            v.z += d.rise;
            v.applyQuaternion(o.q).add(o.p);
            const y = pull[i] > 0.01 ? x : 1;
            aim[3 * i] += (v.x - aim[3 * i]) * y; aim[3 * i + 1] += (v.y - aim[3 * i + 1]) * y; aim[3 * i + 2] += (v.z - aim[3 * i + 2]) * y;
          }
          pull[i] += (d.k - pull[i]) * x;
        }
      }
    }
  }

  /** Everything as it is at a moment: a matter of time alone, whichever way it was reached. */
  place(t: number, arm = 0): void {
    this.poses = new Map();
    this.aims(t);
    for (const rope of this.ropes) {
      const m = this.motion?.ropes[rope.id];
      if (arm && rope.id === 'encoder' && this.motion) shapeAt(this.motion.swing.angle, this.motion.swing.x, arm, rope.x);
      else if (m) shapeAt(m.t, m.x, t, rope.x);
      else rope.x.set(rope.aim);
      if (m) this.join(rope, t);
    }
  }

  /** Between two stored moments a wire moves in a straight line, what it is fixed to may turn: its ends stay on that. */
  private join({ id, n, x, home }: Rope, t: number): void {
    for (const e of ['a', 'b'] as const) {
      const o = this.pose(`${id}.${e}`, t), i = e === 'a' ? 0 : 3 * n - 3;
      v.set(home[i], home[i + 1], home[i + 2]).applyQuaternion(o.q).add(o.p);
      v.set(v.x - x[i], v.y - x[i + 1], v.z - x[i + 2]);
      if (v.lengthSq() < 1e-6) continue;
      for (let k = 0; k < 10; k++) {
        const j = e === 'a' ? 3 * k : i - 3 * k, w = 1 - k / 10;
        x[j] += v.x * w; x[j + 1] += v.y * w; x[j + 2] += v.z * w;
      }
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
      // how much of it lies as in the finished rig, without a hard change from one place to the next
      let fit: Float64Array | null = null;
      if (b.loose) {
        let k = Float64Array.from(rope.pull);
        for (let r = 0; r < 6; r++) k = k.map((x, i) => (k[Math.max(0, i - 1)] + 2 * x + k[Math.min(n - 1, i + 1)]) / 4);
        fit = new Float64Array(m);
        for (let j = 0; j < m; j++) { const u = (j * (n - 1)) / (m - 1), i = Math.min(n - 2, Math.floor(u)); fit[j] = Math.max(b.loose.own[j], k[i] + (k[i + 1] - k[i]) * (u - i)); }
      }
      off.forEach((o, i) => {
        const list = b.strands.filter((s) => s.rope === rope.id && s.at.length === 4 * m), per = list.length / off.length;
        for (let k = 0; k < per; k++) {
          const s = list[i * per + k];
          for (let j = 0; j < m; j++) {
            const [T_, S, B] = frame(line, side, m, j);
            let x = o[3 * j], y = o[3 * j + 1], z = o[3 * j + 2];
            if (fit) { const f = fit[j], l = b.loose!.off[i]; x *= f; y = l[3 * j + 1] + (y - l[3 * j + 1]) * f; z = l[3 * j + 2] + (z - l[3 * j + 2]) * f; }
            s.at[4 * j] = line[3 * j] + T_.x * x + S.x * y + B.x * z;
            s.at[4 * j + 1] = line[3 * j + 1] + T_.y * x + S.y * y + B.y * z;
            s.at[4 * j + 2] = line[3 * j + 2] + T_.z * x + S.z * y + B.z * z;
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
    const gathered = T.value(`gather:${s.id}`, t), share = list.map((_, i) => (i === 0 ? 1 : gathered)), all = share.reduce((a, b) => a + b, 0);
    const start = (-s.length - 6) * (1 - on) + s.away * (on - over);
    for (let i = 0; i < n; i++) {
      const d = (i / (n - 1)) * s.length;
      if (on <= 0) v.set(d, 0, 0).applyQuaternion(o.q).add(o.p);
      else {
        v.set(0, 0, 0);
        for (const [q, r] of list.entries()) {
          const u = (start + d) / r.gap, j = Math.max(0, Math.min(r.n - 2, Math.floor(u))), f = u - j;
          for (let k = 0; k < 3; k++) v.setComponent(k, v.getComponent(k) + (r.x[3 * j + k] + (r.x[3 * j + 3 + k] - r.x[3 * j + k]) * f) * share[q] / all);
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
    for (let i = 0; i < n; i++) {
      const j = Math.round((i * (m - 1)) / (n - 1));
      let o: Pose | null = null, k = 0;
      if (i < 2 || i > n - 3) { o = this.pose(`${rope.id}.${i < 2 ? 'a' : 'b'}`, t); k = 4; }
      else if (rope.pull[i] > 0.3) {
        for (const d of list) if (d.k > 0.3 && t >= d.t0 && i / (n - 1) >= d.a && i / (n - 1) <= d.b) o = this.pose(d.frame, t);
        k = rope.pull[i];
      }
      if (!o) continue;
      const [tan, s, bi] = frame(line, side, m, j);
      v.set(homeSide[3 * j], homeSide[3 * j + 1], homeSide[3 * j + 2]).applyQuaternion(o.q);
      v.addScaledVector(tan, -v.dot(tan));
      let e = Math.atan2(v.dot(bi), v.dot(s));
      e += 2 * Math.PI * Math.round((roll[i] - e) / (2 * Math.PI));
      err[i] = e;
      weight[i] = k;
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
