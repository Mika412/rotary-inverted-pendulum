/**
 * All wires of the rig at a moment: the ropes take their stored shape, and where
 * their ends are and what draws them to a place come from the timeline. Gives the
 * drawing code one centre line and one direction per point of every wire.
 */
import { Quaternion, Vector3 } from 'three';
import { abreast, centreline, even, LOOSE, NODES, SLEEVES, STIFF, type Build, type Sleeve, type WireFile } from './build.ts';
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

/** How wires that run together lie across their common line, at each of its points. Angles in the direction frames of the finished rig. */
interface Lay {
  /** Distance of neighbours. */
  gap: number;
  /** Direction of their row, in the finished rig and while the cable hangs loose. */
  turn: [Float64Array, Float64Array];
  /** The first of these without its sudden changes. */
  calm: Float64Array;
  /** Angle between neighbours: 0 side by side, a quarter turn as a twisted cable. */
  curl: [Float64Array, Float64Array];
  /** What is left to their real places, y and z per wire. */
  rest: [Float64Array, Float64Array];
  /** Where they are always as in the finished rig: at their holes and plugs. */
  own: Float64Array;
  /** Points of the line over which a turn runs out. */
  ease: number;
}

/** Place of wire k of `many` in a row that is curled up by `curl`: neighbours stay `gap` apart, so none gets into another while it is rolled up or laid flat. */
function inRow(k: number, many: number, gap: number, curl: number, out: { y: number; z: number }): void {
  const a = (k - (many - 1) / 2) * curl, r = curl > 1e-3 ? gap / 2 / Math.sin(curl / 2) : 0;
  if (!r) { out.y = (k - (many - 1) / 2) * gap; out.z = 0; return; }
  let c = 0;
  for (let i = 0; i < many; i++) c += Math.cos((i - (many - 1) / 2) * curl) / many;
  out.y = r * Math.sin(a); out.z = r * (c - Math.cos(a));
}

const at2 = { y: 0, z: 0 };
/** Works out the lay from the wires' places in the finished rig, `step` mm from point to point. */
function layOf(home: Float32Array[], step: number, twisted: boolean, stub: [number, number]): Lay {
  const many = home.length, m = home[0].length / 3, gap = twisted ? 0.655 : 1.27, H = twisted ? Math.PI / 2 : 0;
  const turn = new Float64Array(m), curl = new Float64Array(m), rest = new Float64Array(2 * many * m);
  const y = new Float64Array(many), z = new Float64Array(many);
  let was = 0;
  for (let j = 0; j < m; j++) {
    let my = 0, mz = 0;
    for (const o of home) { my += o[3 * j + 1] / many; mz += o[3 * j + 2] / many; }
    home.forEach((o, k) => { y[k] = o[3 * j + 1] - my; z[k] = o[3 * j + 2] - mz; });
    // the curl and the direction that come nearest to it
    let best = Infinity;
    for (let q = 0; q <= (twisted ? 18 : 0); q++) {
      const h = twisted ? (H * q) / 18 : 0;
      let c = 0, s = 0, e = 0;
      for (let k = 0; k < many; k++) { inRow(k, many, gap, h, at2); c += at2.y * y[k] + at2.z * z[k]; s += at2.y * z[k] - at2.z * y[k]; e += at2.y ** 2 + at2.z ** 2 + y[k] ** 2 + z[k] ** 2; }
      e -= 2 * Math.hypot(c, s);
      if (e < best - 1e-9) { best = e; curl[j] = h; turn[j] = Math.atan2(s, c); }
    }
    turn[j] += 2 * Math.PI * Math.round((was - turn[j]) / (2 * Math.PI));
    was = turn[j];
    const co = Math.cos(turn[j]), si = Math.sin(turn[j]);
    for (let k = 0; k < many; k++) { inRow(k, many, gap, curl[j], at2); rest[2 * (k * m + j)] = co * (y[k] + my) + si * (z[k] + mz) - at2.y; rest[2 * (k * m + j) + 1] = -si * (y[k] + my) + co * (z[k] + mz) - at2.z; }
  }
  // the ends, where they part for their holes
  let first = 0, last = m - 1;
  if (twisted) { first = Math.round(stub[0] * m); last = Math.round((1 - stub[1]) * m); } else { first = Math.round(3 / step); last = m - 1 - first; }
  const own = new Float64Array(m), loose = turn.slice(), rolled = new Float64Array(m).fill(H), spread = new Float64Array(2 * many * m);
  for (let j = 0; j < m; j++) own[j] = Math.max(1 - soft((j - first) / 8), soft((j - last + 8) / 8));
  // hanging loose it has as many turns as in the rig, spread evenly between the ends
  for (let j = first; j <= last; j++) loose[j] = turn[first] + ((turn[last] - turn[first]) * (j - first)) / (last - first);
  if (!twisted) {
    // from the pins of a plug into a flat ribbon: as in the rig, but drawn together soon, and never into each other
    const p = spread, near = (j: number) => soft((Math.min(j, m - 1 - j) * step - 4) / 14), want = new Float64Array(2 * many * m);
    for (let k = 0; k < many; k++) for (let j = 0; j < m; j++) {
      const i = 2 * (k * m + j), w = 1 - near(j);
      inRow(k, many, gap, 0, at2);
      for (const c of [0, 1]) p[i + c] = want[i + c] = (c ? at2.z : at2.y) + rest[i + c] * w;
    }
    for (let r = 0; r < 500; r++) {
      if (r < 440) for (let k = 0; k < many; k++) for (let j = 1; j < m - 1; j++) for (const c of [0, 1]) {
        const i = 2 * (k * m + j) + c;
        p[i] += 0.25 * ((p[i - 2] + p[i + 2]) / 2 - p[i]) + 0.02 * (want[i] - p[i]);
      }
      for (let j = 0; j < m; j++) for (let a = 0; a < many; a++) for (let b = a + 1; b < many; b++) {
        const u = 2 * (a * m + j), w = 2 * (b * m + j);
        let dy = p[w] - p[u], dz = p[w + 1] - p[u + 1];
        const d = Math.hypot(dy, dz) || 1e-6, f = (gap - d) / 2 / d;
        if (f <= 0) continue;
        dy *= f; dz *= f;
        p[u] -= dy; p[u + 1] -= dz; p[w] += dy; p[w + 1] += dz;
      }
    }
    for (let k = 0; k < many; k++) for (let j = 0; j < m; j++) { inRow(k, many, gap, 0, at2); p[2 * (k * m + j)] -= at2.y; p[2 * (k * m + j) + 1] -= at2.z; }
  }
  let calm = turn.slice();
  for (let r = 0; r < 40; r++) calm = calm.map((x, j) => (calm[Math.max(0, j - 1)] + 2 * x + calm[Math.min(m - 1, j + 1)]) / 4);
  return { gap, calm, turn: [turn, loose], curl: [curl, rolled], rest: [rest, spread], own, ease: (twisted ? 50 : 25) / step };
}

const gap3 = [0, 0, 0];
/** Wires that run together and touch push each other aside, most of all the one that is not yet in its place: there, `fit` is 1. */
function apart(p: Float64Array[], fit: Float64Array, wide: number): void {
  const m = fit.length, W = 9;
  // two that are both in their place share what is left
  const free = (j: number) => 1.02 - fit[j];
  for (let r = 0, deep = 1; r < 12 && deep > 0.004; r++) {
    deep = 0;
    for (let a = 0; a < p.length; a++) for (let b = 0; b < p.length; b++) {
      if (a === b) continue;
      const A = p[a], B = p[b];
      for (let j = 0; j < m; j++) {
        let near = 2 * wide * wide, k = -1;
        for (let i = Math.max(0, j - W); i <= Math.min(m - 1, j + W); i++) {
          const x = A[3 * j] - B[3 * i], y = A[3 * j + 1] - B[3 * i + 1], z = A[3 * j + 2] - B[3 * i + 2], d = x * x + y * y + z * z;
          if (d < near) { near = d; k = i; }
        }
        if (k < 0) continue;
        // the nearest place on the other wire is mostly between two of its points
        let d = Infinity, i = 0, s = 0;
        for (let q = Math.max(0, k - 1); q <= Math.min(m - 2, k); q++) {
          let along = 0, long = 0, e = 0;
          for (let c = 0; c < 3; c++) { const T = B[3 * q + 3 + c] - B[3 * q + c]; along += (A[3 * j + c] - B[3 * q + c]) * T; long += T * T; }
          along = Math.max(0, Math.min(1, along / (long || 1)));
          for (let c = 0; c < 3; c++) e += (A[3 * j + c] - B[3 * q + c] - along * (B[3 * q + 3 + c] - B[3 * q + c])) ** 2;
          if (e < d) { d = e; i = q; s = along; }
        }
        d = Math.sqrt(d) || 1e-6;
        if (d >= wide) continue;
        deep = Math.max(deep, wide - d);
        for (let c = 0; c < 3; c++) gap3[c] = A[3 * j + c] - B[3 * i + c] - s * (B[3 * i + 3 + c] - B[3 * i + c]);
        const u = free(j), v = free(i) * (1 - s), w = free(i + 1) * s, by = (wide - d) / d / (u + v * (1 - s) + w * s);
        for (let c = 0; c < 3; c++) { const e = gap3[c] * by; A[3 * j + c] += e * u; B[3 * i + c] -= e * v; B[3 * i + 3 + c] -= e * w; }
      }
    }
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
  /** The same for several wires: how they lie across the bundle, held as in the rig or loose. */
  lay: Lay | null;
  roll: Float64Array;
  strands: Strand[];
  /** Where its wires are now, one list per wire. */
  at: Float64Array[];
  tip: { a: { n: Vector3 }; b: { n: Vector3 } };
}

/** Bare metal at the ends, mm, and its radius. */
const BARE: Record<string, [number, number, number]> = { 'power-switched': [2.2, 1.8, 0.8], 'power-in': [3, 1.8, 0.8], 'gnd-board': [2.5, 1.6, 0.3], 'gnd-loop-1': [2.5, 1.4, 0.3], 'gnd-loop-2': [2.5, 1.4, 0.3], encoder: [1.6, 0, 0.3], 'motor-a': [0, 0, 0.3], 'motor-b': [0, 0, 0.3] };

export class Cables {
  private build: Build;
  readonly ropes: Rope[] = [];
  readonly strands: Strand[] = [];
  private readonly bundles = new Map<string, Bundle>();
  private readonly turns = new Map<string, { t: number[]; at: Float64Array }>();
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
      const rope = new Rope(id, home, many ? (id === 'encoder' ? 0.79 : 2.54) : list[0].r);
      this.ropes.push(rope);
      const line = new Float64Array(3 * m), homeSide = new Float64Array(3 * m);
      finer(home, n, m, line);
      const d0 = v.set(line[3] - line[0], line[4] - line[1], line[5] - line[2]).normalize();
      carry(line, m, Math.abs(d0.z) < 0.8 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0), homeSide);
      const off = abreast(list).map((x) => {
        const o = new Float32Array(3 * m);
        for (let j = 0; j < m; j++) {
          const [t, s, b] = frame(line, homeSide, m, j);
          v.set(x[3 * j] - line[3 * j], x[3 * j + 1] - line[3 * j + 1], x[3 * j + 2] - line[3 * j + 2]);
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
        rope, m, line, side: new Float64Array(3 * m), homeSide, off, lay: many ? layOf(off, (rope.gap * (n - 1)) / (m - 1), id === 'encoder', [((STIFF['encoder.a'] - 1) / (n - 1)), (STIFF['encoder.b'] - 1) / (n - 1)]) : null, roll: new Float64Array(n), strands, at: list.map(() => new Float64Array(3 * m)),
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

  /** Radius of the room a loose rope takes at one of its points, with the heat shrink that waits on it. */
  room(rope: Rope, i: number): number {
    const s = SLEEVES.find((x) => x.ropes.length === 1 && x.ropes[0] === rope.id);
    return s && i * rope.gap < s.away + s.length + 1 ? s.loose : rope.r;
  }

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
      // how much of it lies as in the finished rig, without a hard change from one place to the next
      let fit: Float64Array | null = null, turn: Float64Array | null = null;
      if (b.lay) {
        const near = (r: number) => (_: number, i: number, k: Float64Array) => { let x = 0; for (let q = Math.max(0, i - r); q <= Math.min(n - 1, i + r); q++) x = Math.max(x, k[q]); return x; };
        let k = Float64Array.from(rope.pull).map(near(3));
        for (let r = 0; r < 6; r++) k = k.map((x, i) => (k[Math.max(0, i - 1)] + 2 * x + k[Math.min(n - 1, i + 1)]) / 4);
        fit = new Float64Array(m);
        for (let j = 0; j < m; j++) { const u = (j * (n - 1)) / (m - 1), i = Math.min(n - 2, Math.floor(u)); fit[j] = Math.max(b.lay.own[j], k[i] + (k[i + 1] - k[i]) * (u - i)); }
        // its turns run out more slowly, so that it is never wound up tight where it goes into its place
        turn = fit.slice();
        for (let j = 1; j < m; j++) turn[j] = Math.max(turn[j], turn[j - 1] - 1 / b.lay.ease);
        for (let j = m - 2; j >= 0; j--) turn[j] = Math.max(turn[j], turn[j + 1] - 1 / b.lay.ease);
      }
      if (many) this.untwist(b, t, fit!);
      const at = b.at;
      off.forEach((o, i) => {
        for (let j = 0; j < m; j++) {
          const [T_, S, B] = frame(line, side, m, j);
          let x = o[3 * j], y = o[3 * j + 1], z = o[3 * j + 2];
          if (fit) {
            const f = fit[j], l = b.lay!, q = 2 * (i * m + j), mix = (a: [Float64Array, Float64Array], c: number) => a[1][c] + (a[0][c] - a[1][c]) * f;
            inRow(i, off.length, l.gap, mix(l.curl, j), at2);
            const a = l.turn[1][j] + (l.calm[j] - l.turn[1][j]) * turn![j] + (l.turn[0][j] - l.calm[j]) * f, co = Math.cos(a), si = Math.sin(a), p = at2.y + mix(l.rest, q), r = at2.z + mix(l.rest, q + 1);
            x *= f; y = co * p - si * r; z = si * p + co * r;
          }
          at[i][3 * j] = line[3 * j] + T_.x * x + S.x * y + B.x * z;
          at[i][3 * j + 1] = line[3 * j + 1] + T_.y * x + S.y * y + B.y * z;
          at[i][3 * j + 2] = line[3 * j + 2] + T_.z * x + S.z * y + B.z * z;
        }
      });
      if (fit) apart(at, fit, 2 * b.strands[0].at[3] + 0.01);
      const per = b.strands.length / off.length;
      b.strands.forEach((s, k) => {
        const p = at[Math.floor(k / per)];
        for (let j = 0; j < m; j++) for (let c = 0; c < 3; c++) { s.at[4 * j + c] = p[3 * j + c]; s.side[4 * j + c] = side[3 * j + c]; }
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

  /** How far the far end of a bundle is turned about its line against the near end, followed through the whole build: a half turn more is not a half turn less. */
  private turnsOf(b: Bundle): { t: number[]; at: Float64Array } | null {
    const { rope, m, homeSide, tip } = b, n = rope.n, file = this.motion?.ropes[rope.id];
    if (!file) return null;
    const known = this.turns.get(rope.id);
    if (known) return known;
    const x = new Float64Array(3 * n), side = new Float64Array(3 * n), at = new Float64Array(file.t.length), T = this.build.time;
    const end = (p: Float64Array, a: Pose, z: Pose, i = n - 1): number => {
      carry(p, n, v.copy(tip.a.n).applyQuaternion(a.q), side);
      const [tan, s, bi] = frame(p, side, n, i), j = 3 * Math.round((i * (m - 1)) / (n - 1));
      v.set(homeSide[j], homeSide[j + 1], homeSide[j + 2]).applyQuaternion(z.q);
      v.addScaledVector(tan, -v.dot(tan));
      return Math.atan2(v.dot(bi), v.dot(s));
    };
    file.t.forEach((t, q) => {
      shapeAt(file.t, file.x, t, x);
      at[q] = whole(end(x, T.at(`${rope.id}.a`, t), T.at(`${rope.id}.b`, t)), q ? at[q - 1] : 0);
    });
    // in the finished rig it has just the turns it has from point to point
    const still: Pose = { p: new Vector3(), q: new Quaternion() };
    let was = 0;
    for (let i = 0; i < n; i++) was = whole(end(rope.home, still, still, i), was);
    const by = 2 * Math.PI * Math.round((was - at[at.length - 1]) / (2 * Math.PI));
    for (let q = 0; q < at.length; q++) at[q] += by;
    const out = { t: file.t as number[], at };
    this.turns.set(rope.id, out);
    return out;
  }

  /** Turn the bundle about its own line so that its wires arrive in the right holes. */
  private untwist(b: Bundle, t: number, fit: Float64Array): void {
    const { rope, m, line, side, homeSide, roll } = b, lay = b.lay!, n = rope.n, T = this.build.time;
    const err = new Float64Array(n), weight = new Float64Array(n), list = T.dresses.get(rope.id) ?? [], turns = this.turnsOf(b);
    const A = STIFF[`${rope.id}.a`] ?? 2, Z = n - (STIFF[`${rope.id}.b`] ?? 2);
    for (let i = 0; i < n; i++) {
      const j = Math.round((i * (m - 1)) / (n - 1));
      let o: Pose | null = null, k = 0;
      if (i < A || i >= Z) { o = this.pose(`${rope.id}.${i < A ? 'a' : 'b'}`, t); k = 1e3; }
      else if (rope.pull[i] > 0.01) {
        for (const d of list) if (d.k > 0 && t >= d.t0 && i / (n - 1) >= d.a && i / (n - 1) <= d.b) o = this.pose(d.frame, t);
        // the nearer it is to its place, the more it lies as it does there
        const far = Math.hypot(rope.x[3 * i] - rope.aim[3 * i], rope.x[3 * i + 1] - rope.aim[3 * i + 1], rope.x[3 * i + 2] - rope.aim[3 * i + 2]), p = rope.pull[i];
        k = (3 * p + 1e3 * Math.max(0, (p - 0.9) / 0.1) ** 3) * Math.exp(-((far / 12) ** 2));
      }
      if (!o || k < 1e-3) continue;
      const [tan, s, bi] = frame(line, side, m, j);
      v.set(homeSide[3 * j], homeSide[3 * j + 1], homeSide[3 * j + 2]).applyQuaternion(o.q);
      v.addScaledVector(tan, -v.dot(tan));
      err[i] = Math.atan2(v.dot(bi), v.dot(s));
      weight[i] = k;
    }
    // no more turns than it takes from the point before, counted from either end
    let i0 = 0, i1 = n - 1, was = 0;
    const held = (i: number) => i < A || i >= Z || rope.pull[i] > 0.995;
    for (; i0 < n && (held(i0) || !turns); i0++) if (weight[i0]) was = err[i0] = whole(err[i0], was);
    if (turns && i0 < n) {
      const q = Math.max(1, turns.t.findIndex((x) => x >= t)), u = Math.min(1, Math.max(0, (t - turns.t[q - 1]) / (turns.t[q] - turns.t[q - 1] || 1)));
      let to = t >= turns.t[turns.t.length - 1] ? turns.at[turns.at.length - 1] : turns.at[q - 1] + (turns.at[q] - turns.at[q - 1]) * u;
      for (; i1 > i0 && held(i1); i1--) if (weight[i1]) to = err[i1] = whole(err[i1], to);
      for (let i = i0; i <= i1; i++) if (weight[i]) {                       // held in between: the way that is nearest, and lightly where that is not clear
        const mid = was + ((to - was) * (i - i0 + 1)) / (i1 - i0 + 2);
        err[i] = whole(err[i], mid);
        weight[i] *= (1 + Math.cos(err[i] - mid)) / 2;
      }
    }
    // smooth between the places where it is given (tridiagonal system)
    const c = new Float64Array(n), d = new Float64Array(n), s = 6;
    const level = () => {
      for (let i = 0; i < n; i++) {
        const lo = i > 0 ? s : 0, hi = i < n - 1 ? s : 0, diag = weight[i] + lo + hi + 1e-9, x = diag - lo * (i > 0 ? c[i - 1] : 0);
        c[i] = hi / x;
        d[i] = (weight[i] * err[i] + lo * (i > 0 ? d[i - 1] : 0)) / x;
      }
      for (let i = n - 1; i >= 0; i--) roll[i] = d[i] + (i < n - 1 ? c[i] * roll[i + 1] : 0);
    };
    level();
    if (rope.id !== 'encoder') {
      // a ribbon bends over its flat side, not over its edge: it turns that way where it is bent
      const x = rope.x;
      for (let i = 1; i < n - 1; i++) {
        const j = Math.round((i * (m - 1)) / (n - 1)), [tan, S, B] = frame(line, side, m, j);
        v.set(x[3 * i - 3] - 2 * x[3 * i] + x[3 * i + 3], x[3 * i - 2] - 2 * x[3 * i + 1] + x[3 * i + 4], x[3 * i - 1] - 2 * x[3 * i + 2] + x[3 * i + 5]).divideScalar(rope.gap);
        v.addScaledVector(tan, -v.dot(tan));
        const bent = v.lengthSq();
        if (bent < 1e-5) continue;
        w.crossVectors(tan, v);
        const flat = Math.atan2(w.dot(B), w.dot(S)) - (lay.turn[1][j] + (lay.turn[0][j] - lay.turn[1][j]) * fit[j]), to = flat + Math.PI * Math.round((roll[i] - flat) / Math.PI);
        const k = 150 * bent * Math.cos(to - roll[i]) ** 2 * (1 - fit[j]);
        err[i] = (err[i] * weight[i] + to * k) / (weight[i] + k || 1);
        weight[i] += k;
      }
      level();
    }
    for (let j = 0; j < m; j++) {
      const u = (j * (n - 1)) / (m - 1), i = Math.min(n - 2, Math.floor(u)), a = roll[i] + (roll[i + 1] - roll[i]) * (u - i);
      const [, S, B] = frame(line, side, m, j), co = Math.cos(a), si = Math.sin(a);
      side[3 * j] = S.x * co + B.x * si; side[3 * j + 1] = S.y * co + B.y * si; side[3 * j + 2] = S.z * co + B.z * si;
    }
  }
}

/** The same direction as the angle `e`, with the number of full turns that brings it nearest to `to`. */
const whole = (e: number, to: number): number => e + 2 * Math.PI * Math.round((to - e) / (2 * Math.PI));

const f1 = new Vector3(), f2 = new Vector3(), f3 = new Vector3();
/** Along, across and the third direction at point j. The vectors are reused. */
function frame(p: Float64Array, s: Float64Array, n: number, j: number): [Vector3, Vector3, Vector3] {
  const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1);
  f1.set(p[3 * b] - p[3 * a], p[3 * b + 1] - p[3 * a + 1], p[3 * b + 2] - p[3 * a + 2]).normalize();
  f2.set(s[3 * j], s[3 * j + 1], s[3 * j + 2]);
  f3.crossVectors(f1, f2);
  return [f1, f2, f3];
}
