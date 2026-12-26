/**
 * How the rig is put together: where everything lies on the bench, and every
 * move, wire and solder joint from there to the finished machine, in the order
 * a person can really do them in.
 */
import { Quaternion, Vector3 } from 'three';
import rig from './rig.json' with { type: 'json' };
import { apply, compose, pose, Timeline, turned, v3, type P3, type Pose, type View } from './timeline.ts';
import type { Block } from './rope.ts';
import type { Driver } from './types.ts';

export interface WireFile {
  board: Record<string, { cover: string; r: number; core: number; bare: number; at: number[] }>;
  ropes: Record<string, { cover: string; r: number; at: number[] }[]>;
}
export interface Joint { id: string; on: string; at: P3; to?: P3; dir: P3; r: number; h: number }
/** Heat shrink: slides over the end of a rope (or of several held together), waits, covers the joint, then tightens. */
export interface Sleeve { id: string; ropes: string[]; cover: string; length: number; stops: [number, number][]; loose: number; away: number }
export interface Build {
  time: Timeline;
  joints: Joint[];
  sleeves: Sleeve[];
  blocks: Block[];
  /** Where each rope lies on the bench at first, world millimetres. */
  bench: Map<string, Float64Array>;
}

const size = rig.size as unknown as Record<string, number[]>;
const [X0, Y0, TOP, PITCH] = rig.board;
const PCB = rig.mm.pcb;
/** A hole of the board, on its printed side, in the finished rig. */
export const hole = (a: string, up = 0): P3 => [X0 - PITCH * (Number(a.slice(1)) - 1), Y0 - PITCH * (a.charCodeAt(0) - 65), TOP + up];
const middle = (id: string): P3 => { const s = size[id]; return [(s[0] + s[3]) / 2, (s[1] + s[4]) / 2, (s[2] + s[5]) / 2]; };

export const LOOSE = ['power-in', 'power-switched', 'gnd-board', 'gnd-loop-1', 'gnd-loop-2', 'encoder', 'motor-a', 'motor-b'] as const;
export const FEET = ['foot-1', 'foot-2', 'foot-3', 'foot-4'];
const SOCKETS = ['nano-socket-a', 'nano-socket-d', 'driver-socket-logic', 'driver-socket-motor', 'header-coil'];
const POWER = ['vmot', 'vin', 'gnd-link', 'gnd-nano', 'v5-driver', 'v5-mode'], SIGNAL = ['step', 'enable', 'dir'];
/** Where the board is held for soldering. */
const HOLD: P3 = [0, -150, rig.mm.hold];
const RAISE = 1.55;                                                  // the feet lift the box by this much

/** Mean of the wires that run together, as `n` points at equal distances. */
export function centreline(wires: { at: number[] }[], n: number): Float64Array {
  const m = wires[0].at.length / 3, c = new Float64Array(3 * m);
  for (const w of wires) for (let i = 0; i < 3 * m; i++) c[i] += w.at[i] / 100 / wires.length;
  return even(c, n);
}
export function even(c: Float64Array, n: number): Float64Array {
  const m = c.length / 3, run = [0];
  for (let i = 1; i < m; i++) run.push(run[i - 1] + Math.hypot(c[3 * i] - c[3 * i - 3], c[3 * i + 1] - c[3 * i - 2], c[3 * i + 2] - c[3 * i - 1]));
  const out = new Float64Array(3 * n);
  let k = 1;
  for (let i = 0; i < n; i++) {
    const s = (run[m - 1] * i) / (n - 1);
    while (k < m - 1 && run[k] < s) k++;
    const f = (s - run[k - 1]) / (run[k] - run[k - 1] || 1);
    for (let j = 0; j < 3; j++) out[3 * i + j] = c[3 * (k - 1) + j] * (1 - f) + c[3 * k + j] * f;
  }
  return out;
}
/** Points along a rope for the physics: about one every 3 mm. */
export const NODES: Record<string, number> = { 'power-in': 34, 'power-switched': 34, 'gnd-board': 12, 'gnd-loop-1': 27, 'gnd-loop-2': 27, encoder: 90, 'motor-a': 34, 'motor-b': 28 };

export const SLEEVES: Sleeve[] = [
  { id: 'shrink-minus', ropes: ['gnd-board', 'gnd-loop-1', 'gnd-loop-2'], cover: 'shrink_black', length: 11, stops: [[0, 1.05], [2, 1.35], [9, 1.35], [11, 1.2]], loose: 1.75, away: 11.5 },
  { id: 'shrink-plus', ropes: ['power-in'], cover: 'shrink_red', length: 15.5, stops: [[0, 1.2], [3, 1.45], [4.5, 1.72], [14.5, 1.72], [15.5, 1.62]], loose: 2.2, away: 24 },
];

export function makeBuild(wires: WireFile, driver: Driver): Build {
  const T = new Timeline();
  const joints: Joint[] = [], bench = new Map<string, Float64Array>();
  const homes = Object.fromEntries(LOOSE.map((id) => [id, centreline(wires.ropes[id], NODES[id])]));
  /** An end of a rope in the finished rig, and the way the rope leaves it. */
  const tip = (rope: string, e: 'a' | 'b') => {
    const h = homes[rope], n = h.length / 3, i = e === 'a' ? 0 : n - 1, j = e === 'a' ? 1 : n - 2;
    const p = new Vector3(h[3 * i], h[3 * i + 1], h[3 * i + 2]);
    return { p, d: new Vector3(h[3 * j], h[3 * j + 1], h[3 * j + 2]).sub(p).normalize() };
  };
  /** Pose that puts an end at a point with the rope leaving it along `d`, turned about itself by `roll`. */
  const hold = (end: string, at: P3, d: P3, roll = 0): Pose => {
    const [rope, e] = end.split('.') as [string, 'a' | 'b'], h = tip(rope, e), to = v3(d).normalize();
    const q = new Quaternion().setFromAxisAngle(to, (roll * Math.PI) / 180).multiply(new Quaternion().setFromUnitVectors(h.d, to));
    return { q, p: v3(at).sub(h.p.applyQuaternion(q)) };
  };

  // --- the bench ---------------------------------------------------------------

  /** Lying on the bench at x, y, turned by q from the way it sits in the rig. */
  const rest = (id: string, x: number, y: number, q = new Quaternion(), up = 0) => {
    const s = size[id], m = v3(middle(id)).applyQuaternion(q);
    let low = Infinity;
    for (let i = 0; i < 8; i++) low = Math.min(low, new Vector3(s[i & 1 ? 3 : 0], s[i & 2 ? 4 : 1], s[i & 4 ? 5 : 2]).applyQuaternion(q).z);
    T.add(id, middle(id), null, { q, p: new Vector3(x - m.x, y - m.y, up - low) });
  };
  const child = (id: string, parent: string, at?: Pose) => T.add(id, middle(id), parent, at);

  rest('base', 0, 0);
  T.add('turn', [0, 0, 0], null, pose(HOLD));
  T.add('holder', [0, 0, 0], null, pose(HOLD));
  T.add('ring', [0, 0, 0], null);
  T.add('jaw-left', [-30, 0, 0], 'turn', pose([-5, 0, 0]));
  T.add('jaw-right', [30, 0, 0], 'turn', pose([5, 0, 0]));

  const flat = turned(0, 90, 0), side = turned(90, 0, 0);
  rest('protoboard', -108, -204);
  rest('nano-socket-a', -64, -196, flat);
  rest('nano-socket-d', -64, -222, flat);
  rest('driver-socket-logic', -48, -196, flat);
  rest('driver-socket-motor', -48, -222, flat);
  rest('header-coil', -33, -201, flat);
  rest('cap-electrolytic', 44, -200, side);
  rest('cap-ceramic', 56, -200, side);
  rest('nano', 92, -204);
  rest('driver-drv8825', 122, -194);
  rest('driver-tmc2209', 122, -194);

  rest('jack', -88, -26, turned(90, 0, 20));
  rest('jack-nut', -70, -22, side);
  rest('switch', -92, 10, turned(90, 0, 0));
  FEET.forEach((id, i) => rest(id, -96 + 13 * (i % 2), 40 + 13 * Math.floor(i / 2)));

  rest('bracket', 118, -72);
  rest('motor', 192, -70);
  child('motor-shaft', 'motor');
  rest('motor-heatsink', 118, 14, turned(0, 0, 45));
  rest('hank', 196, 14, turned(-90, 0, 0));

  rest('lid', -160, 96);
  rest('arm', 126, 118, turned(0, 0, 70));
  rest('bearing', 204, 114, side);
  rest('as5600', 70, 78, turned(-90, 0, 0));
  rest('pendulum', -168, -18, turned(90, 0, 8));
  child('coin', 'pendulum');
  rest('magnet', -132, 12, side);

  const cradle = pose([240, -176, 0], turned(0, 0, -38));
  T.add('iron-rest', [0, 0, 20], null, cradle);
  T.add('iron', [0, 0, 0], null, compose(cradle, pose([0, -47, 3.4], turned(-62, 0, 0))));
  T.add('solder-spool', middle('solder-spool'), null, pose([266, -92, 0], turned(0, 0, 200)));
  T.add('feed', [0, 0, 0], null, pose([176, -222, 0.45], turned(0, 90, 60)));
  T.add('screwdriver', [0, 0, 0], null, pose([84, -131, 5.3], turned(0, 90, 4)));

  // cut wires, straight, in rows in front of the board
  const wireAt: Record<string, [number, number]> = { vmot: [-30, -252], enable: [-8, -252], dir: [14, -252], step: [42, -252], 'gnd-link': [-30, -243], 'v5-mode': [8, -243], 'gnd-nano': [54, -243], vin: [-18, -234], 'v5-driver': [52, -234] };
  for (const [id, w] of Object.entries(wires.board)) {
    const at = even(new Float64Array(w.at.map((x) => x / 100)), 41), c: P3 = [at[60], at[61], at[62]];
    const d = new Vector3(at[120] - at[0], at[121] - at[1], 0).normalize(), q = new Quaternion().setFromUnitVectors(d, new Vector3(1, 0, 0)), [x, y] = wireAt[id];
    T.add(id, c, null, { q, p: new Vector3(x, y, w.r).sub(v3(c).applyQuaternion(q)) });
  }

  /** A loose cable on the bench: from x, y, off at an angle, bending by so many degrees over its length. */
  const lay = (id: string, x: number, y: number, heading: number, bends: number[], up: { a?: number; b?: number } = {}, rolls: { a?: number; b?: number } = {}) => {
    const n = NODES[id], home = homes[id], r = wires.ropes[id][0].r * (wires.ropes[id].length > 1 ? 2 : 1);
    let L = 0;
    for (let i = 1; i < n; i++) L += Math.hypot(home[3 * i] - home[3 * i - 3], home[3 * i + 1] - home[3 * i - 2], home[3 * i + 2] - home[3 * i - 1]);
    const p = new Float64Array(3 * n), g = L / (n - 1), rise = 14;
    let a = (heading * Math.PI) / 180;
    for (let i = 0; i < n; i++) {
      const lift = Math.max((up.a ?? r) - r > 0 ? ((up.a ?? r) - r) * Math.max(0, 1 - (i * g) / rise) : 0, ((up.b ?? r) - r) * Math.max(0, 1 - ((n - 1 - i) * g) / rise));
      p.set([x, y, r + lift], 3 * i);
      a += ((bends[Math.min(bends.length - 1, Math.floor((i / n) * bends.length))] * Math.PI) / 180) * (bends.length / n);
      x += Math.cos(a) * g;
      y += Math.sin(a) * g;
    }
    bench.set(id, p);
    for (const e of ['a', 'b'] as const) {
      const i = e === 'a' ? 0 : n - 1, j = e === 'a' ? 1 : n - 2, t = tip(id, e);
      const at: P3 = [p[3 * i], p[3 * i + 1], p[3 * i + 2]], d: P3 = [p[3 * j] - at[0], p[3 * j + 1] - at[1], 0];
      T.add(`${id}.${e}`, [t.p.x, t.p.y, t.p.z], null, hold(`${id}.${e}`, at, d, rolls[e] ?? 0));
    }
    T.dresses.set(id, [{ t0: -1e9, t1: -1e9, a: 0, b: 1, frame: null, shape: 'bench', k: 0.75, wave: 0 }]);
  };
  lay('gnd-loop-1', -136, -240, 12, [-30, 30]);
  lay('gnd-loop-2', -136, -247, 12, [-30, 30]);
  lay('gnd-board', -168, -232, 0, [24]);
  lay('power-in', -250, -112, 40, [-90, 40]);
  lay('power-switched', -250, -140, 40, [-90, 40]);
  lay('encoder', -110, -150, 180, [-60, -200, 70, 120], { b: 6 });
  child('encoder-socket-power', 'encoder.b');
  child('encoder-socket-i2c', 'encoder.b');
  const SPADES = [['in', 'power-in.b'], ['switched', 'power-switched.b']] as const;
  SPADES.forEach(([n, end], i) => {
    // the clear sleeve is already on the wire, pushed back; the spade lies beside it
    child(`sleeve-${n}`, end, pose([0, -20, 0]));
    rest(`spade-${n}`, -146, -118 - 26 * i, turned(0, 0, -60));
  });
  for (const s of SLEEVES) T.add(s.id, [s.length / 2, 0, 0], null, pose([-228 + (s.id === 'shrink-plus' ? 0 : 24), -166, s.loose], turned(0, 0, 14)));

  // the motor cable is one piece: two loose tails out of the tied part
  T.add('motor-a.b', [0, 0, 0], 'hank');
  T.add('motor-b.a', [0, 0, 0], 'hank');
  for (const [end, at, d, roll, part] of [['motor-a.a', [234, 40, 2.6], [-1, 0.1, 0], 0, 'motor-plug'], ['motor-b.b', [150, 34, 1.6], [1, -0.2, 0], 0, 'coil-plug']] as const) {
    const [rope, e] = end.split('.') as [string, 'a' | 'b'], t = tip(rope, e);
    T.add(end, [t.p.x, t.p.y, t.p.z], null, hold(end, at as unknown as P3, d as unknown as P3, roll));
    child(part, end);
    T.dresses.set(rope, [{ t0: -1e9, t1: -1e9, a: 0, b: 1, frame: null, shape: 'bench', k: 0, wave: 0 }]);
  }

  // --- helpers -------------------------------------------------------------------

  const B = 'protoboard';
  const each = <K,>(list: readonly K[], gap: number, f: (k: K, i: number) => void) => {
    const t = T.clock;
    let end = t;
    list.forEach((k, i) => { T.clock = t + i * gap; f(k, i); end = Math.max(end, T.clock); });
    T.clock = end;
  };
  const joint = (j: Joint) => { joints.push(j); return j; };
  const aim = (d: Vector3) => new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d.clone().normalize());
  const ironRest = T.at('iron', 0), feedRest = T.at('feed', 0), driverRest = T.at('screwdriver', 0);

  /** The iron goes from joint to joint with the solder beside it; each joint flows as it is touched. `handle`: the way the iron points, in world space. */
  const solder = (list: Joint[], handle: P3, wire: P3, gap = 0.12, via: P3[] = []) => {
    const pts = list.map((j) => {
      const o = T.at(j.on, T.clock), m: P3 = j.to ? [(j.at[0] + j.to[0]) / 2, (j.at[1] + j.to[1]) / 2, (j.at[2] + j.to[2]) / 2] : j.at;
      return { p: apply(o, v3(m)), up: v3(j.dir).applyQuaternion(o.q), h: j.h };
    });
    const come = via.length ? 1.3 : 1.05, t0 = T.clock + come, n = pts.length;
    for (const [id, dir, near] of [['iron', handle, 0.6], ['feed', wire, 1.1]] as const) {
      const off = v3(dir).normalize(), q = aim(off);
      const at = pts.map(({ p, up, h }) => p.clone().addScaledVector(up, h * near).addScaledVector(off, id === 'feed' ? 0.5 : 0));
      T.clock = t0 - come;
      T.move(id, { parent: null, to: { q, p: at[0].clone().addScaledVector(off, 5) }, out: id === 'iron' ? SLIDE : [0, 0, 6], lift: 40, time: come, via });
      T.legs.get(id)!.push({
        t0, t1: t0 + n * gap, parent: null,
        at: (u) => {
          const s = Math.min(n - 1e-6, u * n), i = Math.floor(s), k = Math.min(1, (s - i) / 0.42), e = k * k * (3 - 2 * k);
          const a = i === 0 ? at[0].clone().addScaledVector(off, 5) : at[i - 1], hop = i === 0 ? 0 : Math.min(5, 1 + 0.3 * a.distanceTo(at[i]));
          return { q, p: a.clone().lerp(at[i], e).addScaledVector(off, Math.sin(Math.PI * k) * hop) };
        },
      });
    }
    list.forEach((j, i) => { T.clock = t0; T.ramp(j.id, 1, Math.max(0.12, gap * 0.8), (i + 0.35) * gap); });
    T.clock = t0 + n * gap + 0.1;
  };
  const BACK: P3 = [0, 0, 24];
  // in and out of its stand the iron goes along its own length
  const along = new Vector3(0, 0, 84).applyQuaternion(ironRest.q), SLIDE: P3 = [along.x, along.y, along.z];
  const toolsHome = (out = BACK) => {
    const t = T.clock;
    T.move('iron', { parent: null, to: ironRest, from: SLIDE, out, lift: 60, time: 1.35 });
    T.clock = t;
    T.move('feed', { parent: null, to: feedRest, from: [0, 0, 10], out, lift: 50, time: 1.2 });
    T.clock = t + 0.25;
  };
  const turn = (time = 0.95, back = false) => T.spin('turn', [1, 0, 0], back ? -180 : 180, time);

  const under = (a: string, r = 0.88, h = 0.62): Joint => joint({ id: `u:${a}`, on: B, at: hole(a, -PCB), dir: [0, 0, -1], r, h });
  const over = (a: string, r = 0.95, h = 0.7): Joint => joint({ id: `t:${a}`, on: B, at: hole(a), dir: [0, 0, 1], r, h });
  const bridge = (a: string, b: string): Joint => joint({ id: `b:${a}-${b}`, on: B, at: hole(a, -PCB), to: hole(b, -PCB), dir: [0, 0, -1], r: 0.6, h: 0.5 });
  const boardView = (yaw = -24, pitch = 44, wide = 40, dx = 0, dy = 0): View => ({ yaw, pitch, at: [dx, -150 + dy, 42], size: wide });
  const IRON: P3 = [0.55, 0.3, 0.78], FEED: P3 = [-0.7, -0.1, 0.62];

  // --- the board, on the bench -----------------------------------------------------

  T.step('overview', () => T.look({ yaw: -16, pitch: 41, at: [6, -52, 8], size: 208 }, 0));

  T.step('sockets', () => {
    T.look(boardView(-20, 42, 64, -20, -18));
    T.move(B, { parent: 'turn', to: pose([-middle(B)[0], -middle(B)[1], -middle(B)[2]]), from: [0, 0, 18], lift: 40, time: 1.0 });
    T.together(() => T.move('jaw-left', { to: pose(), lift: 0, time: 0.3 }), () => T.move('jaw-right', { to: pose(), lift: 0, time: 0.3 }));
    each(SOCKETS, 0.3, (id) => T.move(id, { parent: B, from: [0, 0, 10], lift: 34, time: 0.85 }));
    T.look(boardView(-20, 48, 40), 1.0);
    turn();
    const pins: Joint[] = [];
    for (const [row, cols] of [[20, 'EFGHIJKL'], [14, 'HGFEDCBA'], [9, 'EFGHIJKL'], [4, 'LKJIHGFE'], [3, 'GHIJ']] as const) for (const c of cols) pins.push(under(`${c}${row}`, 0.9, 1.0));
    solder(pins, IRON, FEED, 0.085);
    toolsHome();
    T.look(boardView(26, 46, 42), 1.3);
    turn(0.95, true);
  });

  T.step('capacitors', () => {
    T.look(boardView(26, 40, 32, 14, 6));
    each(['cap-electrolytic', 'cap-ceramic'], 0.55, (id) => T.move(id, { parent: B, from: [0, 0, 11], lift: 34, time: 0.95 }));
  });

  const place = (id: string) => {
    const t = T.clock;
    T.ramp(`bend:${id}`, 1, 0.5, 0.2);
    T.clock = t;
    T.move(id, { parent: B, from: [0, 0, 11], lift: 30, time: 1.0 });
  };
  T.step('power-wires', () => { T.look(boardView(-14, 54, 44, 0, -10)); each(POWER, 0.62, place); T.look(boardView(-14, 58, 34), 0.8); });
  T.step('signal-wires', () => { T.look(boardView(-10, 56, 40, 0, -6)); each(SIGNAL, 0.62, place); T.look(boardView(-10, 58, 32), 0.8); });

  T.step('leads', () => {
    T.look({ yaw: -30, pitch: 50, at: [-190, -128, 6], size: 60 });
    // spades onto the thick leads, then the clear sleeves over them
    each(SPADES, 0.35, ([n, end]) => {
      T.move(`spade-${n}`, { parent: end, from: [0, 11, 0], lift: 16, time: 0.95 });
      T.move(`sleeve-${n}`, { lift: 0, time: 0.4 });
    });
    T.look(boardView(-18, 46, 60, -8, 0), 1.0);
    // the thick lead leaves over the back edge of the board, the short thin one stands up by itself
    T.free('power-switched');
    T.together(
      () => T.move('power-switched.a', { parent: B, from: [0, 0, 10], lift: 40, time: 1.3 }),
      () => T.move('power-switched.b', { to: hold('power-switched.b', [20, -103, 3], [-0.8, -0.6, 0]), lift: 56, time: 1.3 }),
    );
    T.free('gnd-board', 0, 1, 0.1);
    T.dress('gnd-board', B, { k: 0.95, time: 0.4, after: 0.95 });
    T.together(
      () => T.move('gnd-board.a', { parent: B, from: [0, 0, 9], lift: 40, time: 1.1 }),
      () => T.move('gnd-board.b', { parent: B, from: [0, 0, 9], lift: 40, time: 1.1 }),
    );
    T.look(boardView(-8, 48, 34, 8, 8), 0.8);
    solder([over('A6', 1.35, 1.3), over('C7')], [-0.42, 0.5, 0.76], [0.2, -0.62, 0.76], 0.42);
    toolsHome();
  });

  T.step('encoder-cable', () => {
    T.look(boardView(-34, 42, 60, -34, 4));
    // it leaves over the back edge, clear of the posts, so that the board can turn
    T.free('encoder');
    T.together(
      () => T.move('encoder.a', { parent: B, from: [0, 0, 10], lift: 40, time: 1.2, after: 0.5 }),
      () => T.move('encoder.b', { to: hold('encoder.b', [-15, -52, 190], [0, -0.5, -0.85]), lift: 40, time: 1.0 }),
    );
    T.dress('encoder', B, { a: 0, b: 0.06, k: 0.95, time: 0.3, after: -0.35 });
    T.move('encoder.b', { to: hold('encoder.b', [-116, -84, 7], [0.9, -0.4, 0]), lift: 0, time: 0.8 });
    T.grip('encoder.b', 0, 0.3);
    T.look(boardView(-34, 50, 34, -14, 0), 0.8);
    solder(['K18', 'J18', 'F19', 'E19'].map((h) => over(h, 0.85, 0.6)), [0.2, -0.62, 0.76], [-0.75, -0.1, 0.62], 0.36);
    toolsHome();
  });

  T.step('underside', () => {
    T.look(boardView(-20, 50, 40));
    turn(1.1, true);
    const list: Joint[] = [], done = new Set(joints.filter((j) => j.id.startsWith('u:')).map((j) => j.id.slice(2)));
    for (const run of nets(driver)) {
      for (const [i, h] of run.entries()) {
        if (!done.has(h)) { list.push(under(h)); done.add(h); }
        if (i > 0) list.push(...run.slice(0, i).filter((p) => linked(driver, p, h)).map((p) => bridge(p, h)));
      }
    }
    for (const h of [...rig.wires.flatMap((w) => [w.from, w.to]), ...Object.values(rig.encoder).map((e) => e.hole), 'A6', 'C7', 'A4', 'A5', 'C4', 'C5']) if (!done.has(h)) { list.push(under(h)); done.add(h); }
    T.look(boardView(-20, 58, 30), 1.0);
    solder(list, IRON, FEED, 0.085);
    // solder runs up through the holes to the other side
    for (const w of rig.wires) for (const h of [w.from, w.to]) { over(h); const u = T.ramps.get(`u:${h}`)![0]; T.ramps.set(`t:${h}`, [{ ...u, t0: u.t0 + 0.05 }]); }
    toolsHome();
  });

  T.step('ground-leads', () => {
    T.look(boardView(-24, 46, 56, -20, 0));
    each(['gnd-loop-1', 'gnd-loop-2'], 0.45, (id, i) => {
      T.free(id);
      const t = T.clock;
      // over the front edge of the board, then let go
      T.move(`${id}.a`, { to: hold(`${id}.a`, [-31 + 7 * i, -190, 62], [0, 0.95, -0.3]), lift: 40, time: 1.1 });
      T.move(`${id}.a`, { to: hold(`${id}.a`, [-31 + 7 * i, -179, 22], [0, 0.15, 1]), lift: 0, time: 0.6, after: 0.55 });
      T.grip(`${id}.a`, 0, 0.3);
      T.clock = t;
      T.dress(id, B, { a: 0.84, b: 1, k: 0.95, time: 0.3, after: 0.95 });
      T.move(`${id}.b`, { parent: B, from: [0, 0, -9], lift: 34, time: 1.0 });
    });
    T.look(boardView(-24, 52, 30, -10, 0), 0.8);
    solder(['K20', 'K19'].map((h) => joint({ id: `g:${h}`, on: B, at: hole(h, -PCB - 0.2), dir: [0, 0, -1], r: 1.15, h: 0.9 })), IRON, FEED, 0.42);
    toolsHome();
    T.look(boardView(-24, 44, 46, -6, 0), 1.0);
    turn(1.2);
  });

  T.step('nano', () => {
    T.look(boardView(-30, 36, 46, 0, 4));
    T.move('nano', { parent: B, from: [0, 0, 13], lift: 46, time: 1.5 });
  });
  T.step('driver', () => {
    T.look(boardView(34, 36, 40, 4, 0));
    T.move('driver-drv8825', { parent: B, from: [0, 0, 13], lift: 46, time: 1.5 });
    const all = T.legs.get('driver-drv8825')!;
    T.legs.set('driver-tmc2209', [T.legs.get('driver-tmc2209')![0], ...all.slice(1)]);
  });

  // --- the box -------------------------------------------------------------------------

  T.step('feet', () => {
    T.look({ yaw: -28, pitch: 36, at: [-24, 8, 60], size: 96 });
    T.move('base', { to: pose([0, 0, 62]), lift: 30, time: 0.7 });
    T.spin('base', [1, 0, 0], 180, 0.8);
    each(FEET, 0.22, (id) => T.move(id, { parent: 'base', from: [0, 0, -52], lift: 130, time: 1.2 }));
    T.wait(0.15);
    T.spin('base', [1, 0, 0], 180, 0.8);
    T.move('base', { to: pose([0, 0, RAISE]), lift: 0, time: 0.5 });
  });

  T.step('board-in', () => {
    T.look({ yaw: -22, pitch: 48, at: [0, -56, 40], size: 118 });
    // take the loose ends in hand, so that none is left under the board
    const up = (end: string, at: P3, d: P3, time = 0.8, via: P3[] = []) => { const t = T.clock; T.move(end, { parent: B, to: hold(end, at, d), lift: 14, time, via }); T.clock = t; T.grip(end, 1, 0.7); };
    up('power-switched.b', [9, 22, 104], [0, 0.1, -1]);
    up('gnd-loop-1.a', [-21, -9, 57], [-0.1, 0, -1], 1.0, [[-29, -196, 58]]);
    up('gnd-loop-2.a', [-18, -9, 57], [-0.1, 0, -1], 1.0, [[-23, -196, 58]]);
    up('encoder.b', [-30, 8, 206], [0, 0, -1], 1.5, [[-44, -88, 130]]);                       // held up straight, so that no slack hangs over the wall
    T.clock += 1.4;
    T.together(() => T.move('jaw-left', { to: pose([-5, 0, 0]), lift: 0, time: 0.3 }), () => T.move('jaw-right', { to: pose([5, 0, 0]), lift: 0, time: 0.3 }));
    T.look({ yaw: -24, pitch: 52, at: [0, 0, 34], size: 84 }, 1.6);
    // in at a slant, the USB socket into its slot first, then the front down onto the corner blocks
    const c: P3 = [-25, 41, 25], tilt = turned(-15, 0, 0), slant: Pose = { q: tilt, p: v3(c).sub(v3(c).applyQuaternion(tilt)) };
    T.together(
      () => T.move(B, { parent: 'base', to: { q: tilt, p: slant.p.clone().add(new Vector3(2.5, -9, 9)) }, from: [0, 0, 58], lift: 110, time: 2.0, turnBy: 0.8 }),
      () => T.move('encoder.b', { parent: 'base', to: hold('encoder.b', [-32, 16, 213], [0, 0, -1]), from: [0, 0, 58], lift: 110, time: 2.0 }),
    );
    T.move(B, { to: slant, lift: 0, time: 0.5 });
    T.spin(B, [1, 0, 0], 15, 0.7, { about: c });
    T.dress('encoder', 'base', { a: 0, b: 0.24, k: 0.98, time: 0.6 });
    T.dress('power-switched', 'base', { a: 0, b: 0.25, k: 0.9, time: 0.6 });               // clear of where the switch will be
    // the leads wait where they are out of the way: the thick one stands by itself, the thin one goes over the back corner
    each([['power-switched.b', [36, -4, 82], [-0.45, 0.1, -1]], ['gnd-loop-1.a', [-9.5, 14, 48], [-0.1, -0.2, -1]], ['gnd-loop-2.a', [-6.5, 14, 48], [-0.1, -0.2, -1]]] as [string, P3, P3][], 0.12, ([end, at, d]) => T.move(end, { parent: 'base', to: hold(end, at, d), lift: 4, time: 0.9 }));
    T.move('encoder.b', { parent: 'base', to: hold('encoder.b', [-108, 42, 6], [1, 0.25, 0.35]), via: [[-118, 44, 190]], lift: 10, time: 1.8 });
    T.grip('encoder.b', 0, 0.4);
    T.wait(0.4);
  });

  T.step('jack', () => {
    T.look({ yaw: -152, pitch: 44, at: [-2, 34, 34], size: 62 });
    T.move('jack', { parent: 'base', from: [0, 26, 0], lift: 90, via: [[-70, 70, 110]], time: 1.7 });
    T.look({ yaw: 12, pitch: 58, at: [-2, 24, 30], size: 44 }, 1.2);
    T.move('jack-nut', { parent: 'base', to: pose([0, -9, 0]), from: [0, 0, 62], lift: 90, time: 1.6 });
    T.spin('jack-nut', [0, -1, 0], 1080, 1.2, { shift: [0, 9, 0] });
    T.move('jack-nut', { time: 0.01, lift: 0 });
  });

  T.step('switch', () => {
    T.look({ yaw: 158, pitch: 40, at: [14, 36, 32], size: 62 });
    T.move('switch', { parent: 'base', from: [0, 28, 0], lift: 90, via: [[-40, 90, 120]], time: 1.9 });
  });

  const shrinkOn = (id: string, end: string, time = 0.7) => {
    // from the bench to the end of the wire, straight in line with it, and on
    const t = tip(...(end.split('.') as [string, 'a']));
    const s = SLEEVES.find((x) => x.id === id)!;
    const q = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), t.d);
    T.move(id, { parent: end, to: { q, p: t.p.clone().addScaledVector(t.d, -s.length - 6) }, lift: 60, time: 1.0 });
    T.ramp(`on:${id}`, 1, time);
    T.clock += time;
  };
  const cover = (id: string) => {
    T.ramp(`over:${id}`, 1, 0.5);
    T.clock += 0.55;
    T.ramp(`shrink:${id}`, 1, 0.5);
    T.clock += 0.5;
  };
  /** Bent to its shape above its place, then down into it. */
  const lower = (id: string, rise: number, after = 0.3) => {
    T.dress(id, 'base', { k: 0.98, time: 0.8, after, rise });
    T.dress(id, 'base', { k: 0.98, time: 0.6, after: after + 0.95 });
  };
  const lug = (id: string, rope: string, r: number, h: number): Joint => { const t = tip(rope, 'a'); return joint({ id, on: 'base', at: [t.p.x, t.p.y - 0.4, t.p.z], dir: [0, 0, 1], r, h }); };
  const DEEP: P3 = [0.1, -0.42, 0.9], OVER: P3[] = [[14, -30, 176]];              // over the lead that stands up in the box

  T.step('ground', () => {
    T.look({ yaw: 24, pitch: 54, at: [-6, 18, 32], size: 42 });
    // one sleeve for all three, on before the joint
    T.free('gnd-board', 0, 0.8, 0.3);
    each(['gnd-loop-1', 'gnd-loop-2', 'gnd-board'], 0.1, (id, i) => T.move(`${id}.a`, { to: hold(`${id}.a`, [[-6.8, 19.9, 33], [-5.6, 19.9, 33], [-6.2, 21, 32]][i] as unknown as P3, [0, 0, -1]), lift: 0, time: 0.6 }));
    shrinkOn('shrink-minus', 'gnd-board.a');
    each(['gnd-loop-1', 'gnd-loop-2', 'gnd-board'], 0, (id) => {
      T.dress(id, 'base', { a: 0, b: 1, k: 0.98, time: 1.1 });
      T.move(`${id}.a`, { parent: 'base', from: [0, -4, 7], lift: 0, time: 1.1 });
    });
    solder([lug('lug-minus', 'gnd-board', 1.15, 1.0)], DEEP, [-0.3, -0.5, 0.8], 0.8, OVER);
    toolsHome([0, -20, 100]);
    cover('shrink-minus');
  });

  T.step('power', () => {
    T.look({ yaw: 26, pitch: 52, at: [-10, 0, 40], size: 74 });
    shrinkOn('shrink-plus', 'power-in.a', 0.5);
    T.free('power-in', 0, 1, 0.4);
    T.together(
      () => T.move('power-in.a', { parent: 'base', from: [0, -4, 82], lift: 130, time: 2.1 }),
      () => T.move('power-in.b', { parent: 'base', to: hold('power-in.b', [28, -36, 84], [-0.3, 0.74, -0.6]), from: [0, 0, 78], lift: 130, time: 2.1 }),
    );
    T.look({ yaw: 14, pitch: 56, at: [4, 16, 30], size: 44 }, 0.9);
    solder([lug('lug-plus', 'power-in', 1.25, 1.1)], DEEP, [0.35, -0.5, 0.8], 0.8, OVER);
    toolsHome([0, -20, 100]);
    cover('shrink-plus');
    T.look({ yaw: 28, pitch: 58, at: [8, 6, 30], size: 48 }, 0.9);
    lower('power-in', 13);
    T.move('power-in.b', { from: [0, -10, 0], lift: 0, via: [[27, -14, 62]], time: 1.5 });
    T.wait(0.1);
    T.free('power-switched', 0, 1, 0.3);
    lower('power-switched', 9);
    T.move('power-switched.b', { from: [0, -10, 0], lift: 26, via: [[30, -10, 72]], time: 1.6 });
  });

  T.step('current', () => {
    T.look({ yaw: 14, pitch: 58, at: [2, 14, 26], size: 34 });
    const q = turned(4, -5, 0), p = new Vector3(-1.35, 18.05, 25.7 + RAISE);
    T.move('screwdriver', { parent: null, to: { q, p }, lift: 80, from: [0, 0, 16], time: 1.4 });
    T.spin('screwdriver', [0.07, -0.09, 1], -55, 0.8, { about: [p.x, p.y, p.z] });
    T.spin('screwdriver', [0.07, -0.09, 1], 25, 0.5, { about: [p.x, p.y, p.z] });
    T.move('screwdriver', { parent: null, to: driverRest, lift: 90, time: 1.1 });
  });

  // --- the motor -------------------------------------------------------------------------

  T.step('bracket', () => {
    T.look({ yaw: -34, pitch: 36, at: [146, -68, 22], size: 66 });
    T.move('motor', { parent: 'bracket', from: [0, 0, 22], lift: 50, time: 1.6 });
  });
  T.step('heatsink', () => {
    T.look({ yaw: 18, pitch: 36, at: [118, -44, 48], size: 74 });
    const at = T.at('bracket', T.clock);
    T.move('bracket', { to: { q: at.q, p: at.p.clone().add(new Vector3(0, 0, 58)) }, lift: 20, time: 0.6 });
    T.spin('bracket', [1, 0, 0], 180, 0.9);
    T.move('motor-heatsink', { parent: 'bracket', from: [0, 0, -26], lift: 60, time: 1.5 });
    T.wait(0.1);
    T.spin('bracket', [1, 0, 0], 180, 0.9);
    T.move('bracket', { to: { q: at.q, p: at.p.clone().setZ(-size['motor-heatsink'][2]) }, lift: 0, time: 0.5 });
  });

  T.step('motor-cable', () => {
    T.look({ yaw: 30, pitch: 48, at: [40, -4, 40], size: 104 });
    // the tied part goes flat against the front wall, its two tails follow
    T.move('motor-a.a', { parent: 'hank', to: hold('motor-a.a', [-27, -15, 124], [0.1, -0.1, -1]), lift: 10, time: 0.7, after: 0.3 });
    T.clock -= 1.0;
    T.move('motor-b.b', { parent: 'hank', to: hold('motor-b.b', [13, -10, 86], [0, -0.1, -1], 0), lift: 10, time: 0.7, after: 0.3 });
    T.clock -= 1.0;
    T.move('hank', { parent: 'base', out: [0, 0, 46], from: [0, 3, 44], lift: 80, time: 2.0 });
    T.look({ yaw: 34, pitch: 54, at: [4, 0, 30], size: 52 }, 1.0);
    lower('motor-b', 12, 0.2);
    T.move('motor-b.b', { parent: B, from: [0, 0, 13], lift: 6, time: 1.4 });
    T.move('motor-a.a', { parent: 'base', to: hold('motor-a.a', [-49, -40, 82], [0.6, 0.15, -0.5]), lift: 6, time: 1.0 });
    T.wait(0.2);
  });

  T.step('motor-in', () => {
    T.look({ yaw: -30, pitch: 42, at: [22, -16, 60], size: 108 });
    T.move('bracket', { parent: 'base', from: [0, 0, 42], lift: 110, time: 2.2 });
    T.look({ yaw: -48, pitch: 48, at: [-22, 0, 54], size: 46 }, 1.0);
    T.dress('motor-a', 'base', { k: 0.98, time: 0.8, after: 0.7 });
    T.move('motor-a.a', { to: pose([-7.5, 0, 0]), from: [0, 0, 24], lift: 24, time: 1.2 });
    T.move('motor-a.a', { lift: 0, time: 0.4 });
  });

  let inPost = 0, closed = 0;
  T.step('lid', () => {
    T.look({ yaw: -26, pitch: 22, at: [-14, 10, 118], size: 128 });
    const UP = 62;
    // the cable is held up straight and the wide hole of the lid goes down over it ...
    T.grip('encoder.b', 1, 0.8);
    T.move('encoder.b', { parent: 'base', to: hold('encoder.b', [0, 0, 212], [0, 0, -1]), out: [0, 0, 20], via: [[-92, 46, 158]], lift: 10, time: 1.5 });
    T.clock -= 0.5;
    T.move('lid', { parent: 'base', to: pose([0, 0, UP]), from: [0, 0, 172], lift: 120, time: 2.3 });
    T.move('ring', { parent: 'lid', to: pose(), lift: 0, time: 0.01 });
    // ... and sideways along the slit into the notched post
    T.ramp('ring:encoder', 1, 0.2);
    T.clock += 0.1;
    T.together(() => T.move('ring', { to: pose([0, rig.mm.boss[1], 0]), lift: 0, time: 0.9 }), () => T.move('encoder.b', { to: hold('encoder.b', [0, 28, 210], [0, 0, -1]), lift: 0, time: 0.9 }));
    T.look({ yaw: -26, pitch: 34, at: [0, 4, 70], size: 74 }, 1.2);
    inPost = T.clock;
    T.together(
      () => T.move('lid', { lift: 0, time: 1.5 }),
      () => T.dress('encoder', 'base', { a: 0.24, b: 0.51, k: 0.98, time: 1.4 }),
      () => T.move('encoder.b', { to: hold('encoder.b', [0, 28, 198], [0, 0, -1]), lift: 0, time: 1.5 }),
    );
    T.ramp('ring:encoder', 0, 0.2);
    closed = T.clock;
    T.move('encoder.b', { to: hold('encoder.b', [-28, -8, 80], [0.1, 1, 0.35]), via: [[-26, 22, 140]], lift: 0, time: 1.2 });
    T.grip('encoder.b', 0, 0.4);
    T.wait(0.4);
  });

  // --- the arm -----------------------------------------------------------------------------

  T.step('bearing', () => {
    T.look({ yaw: 30, pitch: 34, at: [154, 114, 14], size: 60 });
    T.move('bearing', { parent: 'arm', from: [0, -16, 0], lift: 34, time: 1.6 });
  });

  const over_ = 17, flip = turned(0, 180, 0);
  /** Upside down above the shaft, its tail near the post. */
  const HELD: Pose = { q: flip, p: new Vector3(0, 0, 89 * 2 + over_) };
  T.step('sensor', () => {
    T.look({ yaw: 40, pitch: 34, at: [14, 6, 112], size: 82 });
    T.move('arm', { parent: 'base', to: HELD, lift: 80, time: 1.8 });
    const hover = compose(HELD, pose([0, 0, -44]));
    T.move('as5600', { parent: 'base', to: hover, lift: 90, time: 1.6 });
    T.look({ yaw: 52, pitch: 30, at: [0, -26, 130], size: 52 }, 0.9);
    T.grip('encoder.b', 1, 0.8);
    T.move('encoder.b', { parent: 'as5600', out: [0, 0, 26], from: [0, 13, 0], via: [[-20, 40, 112], [0, 46, 162]], lift: 20, time: 2.0 });
    T.move('as5600', { parent: 'arm', from: [0, 0, -40], lift: 0, time: 1.5 });
  });
  T.step('arm-cable', () => {
    T.look({ yaw: 28, pitch: 58, at: [0, -6, 118], size: 40 });
    T.dress('encoder', 'arm', { a: 0.69, b: 1, k: 1, time: 0.5, wave: -1.3 });
    T.wait(1.9);
  });
  T.step('arm-on', () => {
    T.look({ yaw: 54, pitch: 20, at: [0, -8, 88], size: 62 });
    T.spin('arm', [0, 1, 0], 180, 1.3, { shift: [0, 0, 8] });
    T.move('arm', { parent: 'motor-shaft', from: [0, 0, 20], lift: 0, time: 1.3 });
  });

  T.step('magnet', () => {
    T.look({ yaw: 10, pitch: 40, at: [-160, -10, 10], size: 56 });
    T.move('magnet', { parent: 'pendulum', from: [0, 9, 0], lift: 26, time: 1.5 });
  });
  T.step('pendulum', () => {
    T.look({ yaw: 40, pitch: 16, at: [-10, -30, 62], size: 96 });
    T.move('pendulum', { parent: 'arm', from: [0, -30, 0], lift: 80, via: [[-120, -130, 110]], time: 2.2 });
    T.look({ yaw: 58, pitch: 14, at: [0, -40, 72], size: 54 }, 1.0);
    T.wait(0.6);
  });
  T.step('hand-checks', () => { T.look({ yaw: 24, pitch: 28, at: [0, -6, 56], size: 92 }); T.wait(0.6); });
  T.step('finished', () => { T.look({ yaw: 38, pitch: 18, at: [0, -14, 62], size: 100 }); T.wait(0.6); });

  return { time: T, joints, sleeves: SLEEVES, blocks: blocks(inPost, closed), bench };
}

/** What wires rest on and do not go through: plain blocks round the parts. */
function blocks(inPost: number, closed: number): Block[] {
  const out: Block[] = [], w = rig.mm.wall[0], o = rig.mm.wall[1], top = rig.mm.seam, f = rig.mm.floor;
  const add = (part: string, min: P3, max: P3, rim?: boolean, since?: number) => out.push({ part, min: [...min], max: [...max], rim, since });
  add('base', [-o, -o, -2], [o, o, f]);                              // down to the bench: nothing slips under
  add('base', [-o, w, 0], [o, o, top], true);
  add('base', [-o, -o, 0], [o, -w, top], true);
  add('base', [-o, -w, 0], [-w, w, top], true);
  add('base', [w, -w, 0], [o, w, top], true);
  const whole = (id: string) => { const s = size[id]; add(id, [s[0], s[1], s[2]], [s[3], s[4], s[5]]); };
  whole('protoboard');
  out[out.length - 1].plate = true;
  for (const id of ['nano', 'driver-drv8825', 'switch', 'motor-heatsink', 'pendulum', 'nano-socket-a', 'nano-socket-d', 'cap-electrolytic', 'cap-ceramic']) whole(id);
  add('motor', [-21.2, -21.2, 45.9], [21.2, 21.2, 68]);
  // the lid's plate, open in the middle and along the slit
  const h = 11, p = 28;
  add('lid', [-o, -o, top], [o, -h, top + 2]);
  add('lid', [-o, -h, top], [-h, o, top + 2]);
  add('lid', [h, -h, top], [o, o, top + 2]);
  add('lid', [-h, p + 2, top], [h, o, top + 2]);
  for (const x of [-h, h - 3.5]) for (const y of [-h, h - 3.5]) add('lid', [x, y, top], [x + 3.5, y + 3.5, top + 2]);
  // the slit and the notched post, once the cable is in them
  for (const [x0, x1] of [[-h, -1], [1, h]]) {
    add('lid', [x0, h, top], [x1, p + 2, top + 2], false, closed);
    add('lid', [Math.max(x0, -7), 21, top], [Math.min(x1, 7), 35, top + 2.6], false, closed);
    add('lid', [Math.max(x0, -4.6), 23.5, top], [Math.min(x1, 4.6), 32.6, top + 4], false, closed);
    add('lid', [Math.max(x0, -4), 24.1, top + 2], [Math.min(x1, 4), 32, 80], false, inPost);
  }
  add('lid', [-1.4, 29.4, top], [1.4, 32, 80], false, inPost);
  // the wings of the motor bracket
  for (const s of [-1, 1]) {
    add('bracket', [s < 0 ? -41.5 : 27, -12.4, 43.9], [s < 0 ? -27 : 41.5, 12.4, 47.6]);
    add('bracket', [-12.4, s < 0 ? -41.5 : 27, 43.9], [12.4, s < 0 ? -27 : 41.5, 47.6]);
  }
  add('motor', [-10.5, -10.5, 68], [10.5, 10.5, 71.5]);
  add('motor-shaft', [-2.5, -2.5, 68], [2.5, 2.5, 90]);
  // the ledges the motor bracket rests on
  add('base', [-w, -14, 37], [-37.5, 14, 45]);
  add('base', [37.5, -14, 37], [w, 14, 45]);
  add('base', [-14, -w, 37], [14, -37.5, 45]);
  add('base', [-14, 37.5, 37], [14, w, 45]);
  for (const y of [-15.7, 12.3]) { add('base', [-w, y, 37], [-37.5, y + 3.4, 48.9]); add('base', [37.5, y, 37], [w, y + 3.4, 48.9]); add('base', [y, -w, 37], [y + 3.4, -37.5, 48.9]); add('base', [y, 37.5, 37], [y + 3.4, w, 48.9]); }
  add('base', [-13.4, -8.5, f], [-3.4, -6.2, 12.9]);
  // the arm: solid round the shaft, walls round the pocket of the encoder
  const lo = size.arm[2], hi = size.arm[5];
  add('arm', [-14, -30.5, lo], [14, 14, hi]);
  add('arm', [-14, -60, lo], [14, -48, hi]);
  add('arm', [-14, -48, lo], [-11.5, -30.5, hi]);
  add('arm', [11.5, -48, lo], [14, -30.5, hi]);
  add('arm', [-14, -48, hi - 2], [14, -30.5, hi]);
  add('holder', [-52, -8, -42], [52, 8, -35]);
  add('holder', [-50, -28, -42], [-38, 28, -36]);
  add('holder', [38, -28, -42], [50, 28, -36]);
  add('jaw-left', [-39.6, -10, -5], [-28, 10, 5]);
  add('jaw-right', [28, -10, -5], [39.6, 10, 5]);
  for (const x of [-57.5, 49.5]) add('holder', [x, -6.5, -6.5], [x + 8, 6.5, 6.5]);
  for (const x of [-53, 28]) add('holder', [x, -2.6, -2.6], [x + 25, 2.6, 2.6]);
  add('holder', [-48, -6.5, -36], [-40, 6.5, 8]);
  add('holder', [40, -6.5, -36], [48, 6.5, 8]);
  return out;
}

/** Holes joined by solder underneath, net by net, each run in order. */
export function nets(driver: Driver): string[][] {
  const runs: string[][] = [];
  for (const [a, b] of [...rig.bridges.both, ...rig.bridges[driver]] as string[][]) {
    const [x, y] = [a, b].map((h) => runs.find((r) => r.includes(h)));
    if (x && y && x !== y) x.push(...runs.splice(runs.indexOf(y), 1)[0]);
    else if (x && !x.includes(b)) x.push(b);
    else if (y && !y.includes(a)) y.push(a);
    else if (!x && !y) runs.push([a, b]);
  }
  const by = (h: string) => h.charCodeAt(0) * 100 + Number(h.slice(1));
  for (const r of runs) r.sort((p, q) => by(p) - by(q));
  return runs;
}
const linked = (driver: Driver, a: string, b: string) => ([...rig.bridges.both, ...rig.bridges[driver]] as string[][]).some(([p, q]) => (p === a && q === b) || (p === b && q === a));
