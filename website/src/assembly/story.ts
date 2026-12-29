/**
 * The whole build, from loose parts on the mat to the finished rig: where
 * everything lies at first, and one short move for each part.
 *
 * Nothing here is simulated while it plays. The wires are worked out once by
 * scripts/assembly_models/bake.py, checked against every part, and stored in
 * motion.json, so what was checked is what is seen.
 */
import { Quaternion, Vector3 } from 'three';
import { centreline, even, FEET, hole, LOOSE, nets, linked, NODES, SLEEVES, STIFF, type Build, type Joint, type WireFile } from './build.ts';
import rig from './rig.json' with { type: 'json' };
import { apply, compose, inverse, pose, Timeline, turned, v3, type P3, type Pose, type View } from './timeline.ts';
import type { Driver } from './types.ts';

const size = rig.size as unknown as Record<string, number[]>;
const middle = (id: string): P3 => { const s = size[id]; return [(s[0] + s[3]) / 2, (s[1] + s[4]) / 2, (s[2] + s[5]) / 2]; };
/** The feet lift the box by this much. */
const RAISE = 1.55;
/** Middle of the two plugs on the encoder cable, in the finished rig. */
const PLUGS: P3 = [0, -38, 89];
/** Where the encoder cable comes free above the post, along its length. */
export const LOOP = 0.486;
/** And where it goes into the groove of the arm. */
const GROOVE = 0.665;
/** Where the board is put together: the middle of it. */
const WORK: P3 = [-64, -88, 0];
const B = 'protoboard';

/** The short wires in the order they go in: one that passes under another goes before it. */
export function stacked(board: WireFile['board']): string[] {
  const line = Object.fromEntries(Object.entries(board).map(([id, w]) => [id, even(Float64Array.from(w.at, (c) => c / 100), 160)]));
  const below = (a: string, b: string) => {
    let near = 1.35, dz = 0;
    for (let i = 0; i < 160; i++) for (let j = 0; j < 160; j++) {
      const p = line[a], q = line[b], d = Math.hypot(p[3 * i] - q[3 * j], p[3 * i + 1] - q[3 * j + 1]);
      if (d < near) { near = d; dz = q[3 * j + 2] - p[3 * i + 2]; }
    }
    return dz > 0.3;
  };
  const left = ['vmot', 'gnd-link', 'gnd-nano', 'step', 'dir', 'v5-driver', 'v5-mode', 'vin', 'enable'], out: string[] = [];
  while (left.length) out.push(...left.splice(Math.max(0, left.findIndex((id) => !left.some((o) => o !== id && below(o, id)))), 1));
  return out;
}

export function makeStory(wires: WireFile, driver: Driver): Build {
  const T = new Timeline(), joints: Joint[] = [], bench = new Map<string, Float64Array>();
  const homes = Object.fromEntries(LOOSE.map((id) => [id, centreline(wires.ropes[id], NODES[id])]));

  /** An end of a wire in the finished rig, and the way the wire leaves it. */
  const tip = (end: string) => {
    const [rope, e] = end.split('.'), h = homes[rope], n = h.length / 3, i = e === 'a' ? 0 : n - 1, j = e === 'a' ? 1 : n - 2;
    const p = new Vector3(h[3 * i], h[3 * i + 1], h[3 * i + 2]);
    return { p, d: new Vector3(h[3 * j], h[3 * j + 1], h[3 * j + 2]).sub(p).normalize() };
  };
  /** Pose that puts an end at a point with the wire leaving it along `d`, turned about itself by `roll`. */
  const hold = (end: string, at: P3, d: P3, roll = 0): Pose => {
    const h = tip(end), to = v3(d).normalize();
    const q = new Quaternion().setFromAxisAngle(to, (roll * Math.PI) / 180).multiply(new Quaternion().setFromUnitVectors(h.d, to));
    return { q, p: v3(at).sub(h.p.applyQuaternion(q)) };
  };
  const tipAt = (end: string): P3 => { const { p } = tip(end); return [p.x, p.y, p.z]; };
  const long = (rope: string) => {
    const h = homes[rope];
    let L = 0;
    for (let k = 3; k < h.length; k += 3) L += Math.hypot(h[k] - h[k - 3], h[k + 1] - h[k - 2], h[k + 2] - h[k - 1]);
    return L;
  };
  /** Where an end is when its wire is in its place only up to `u`, and from there runs straight along `d`. */
  const stand = (end: string, u: number, d: P3, roll = 0): Pose => {
    const [rope, e] = end.split('.'), h = homes[rope], n = h.length / 3, i = Math.round(u * (n - 1)), to = v3(d).normalize();
    const at = new Vector3(h[3 * i], h[3 * i + 1], h[3 * i + 2]).addScaledVector(to, long(rope) * (e === 'a' ? u : 1 - u) * 0.992);
    return hold(end, [at.x, at.y, at.z], [-to.x, -to.y, -to.z], roll);
  };
  /** Pose that puts the point c of a part at p. */
  const put = (c: P3, p: P3, q = new Quaternion()): Pose => ({ q, p: v3(p).sub(v3(c).applyQuaternion(q)) });
  const plus = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

  // --- where everything is at first ------------------------------------------------

  /** Lying on the mat with its middle at x, y, turned by q from the way it sits in the rig. */
  const rest = (id: string, x: number, y: number, q = new Quaternion(), low = size[id]) => {
    const m = v3(middle(id)).applyQuaternion(q);
    let z = Infinity;
    for (let i = 0; i < 8; i++) z = Math.min(z, new Vector3(low[i & 1 ? 3 : 0], low[i & 2 ? 4 : 1], low[i & 4 ? 5 : 2]).applyQuaternion(q).z);
    T.add(id, middle(id), null, { q, p: new Vector3(x - m.x, y - m.y, -z) });
  };
  const child = (id: string, parent: string) => T.add(id, middle(id), parent);
  const flat = turned(0, 90, 0), side = turned(90, 0, 0), over = turned(0, 180, 0);

  T.add('base', middle('base'), null, pose([0, 0, RAISE]));
  FEET.forEach((id, i) => rest(id, -18 + 12 * i, -66));

  // round the board: what goes on it
  rest(B, WORK[0], WORK[1]);
  ['nano-socket-d', 'nano-socket-a', 'driver-socket-logic', 'driver-socket-motor'].forEach((id, i) => rest(id, -92 + 15 * i, -128, flat));
  rest('header-coil', -32, -126, flat);
  rest('cap-electrolytic', -20, -124, side);
  rest('cap-ceramic', -12, -124, side);
  rest('nano', -114, -90);
  for (const id of ['driver-drv8825', 'driver-tmc2209']) rest(id, 16, -102);
  // the short wires, cut and bent, in rows in front of them
  const cut = Object.entries(wires.board).map(([id, w]) => {
    const p = Array.from({ length: w.at.length / 3 }, (_, i) => new Vector3(w.at[3 * i], w.at[3 * i + 1], w.at[3 * i + 2]).divideScalar(100));
    const d = p[p.length - 1].clone().sub(p[0]).setZ(0).normalize(), q = new Quaternion().setFromUnitVectors(d, new Vector3(1, 0, 0));
    const all = p.map((x) => x.clone().applyQuaternion(q)), lo = (k: 'x' | 'y' | 'z') => Math.min(...all.map((x) => x[k])), hi = (k: 'x' | 'y') => Math.max(...all.map((x) => x[k]));
    return { id, q, c: p[Math.floor(p.length / 2)], x: lo('x'), y: hi('y'), z: lo('z'), wide: hi('x') - lo('x'), deep: hi('y') - lo('y') };
  }).sort((a, b) => a.deep - b.deep);
  let x = -100, y = -146, deep = 0;
  for (const w of cut) {
    if (x + w.wide > 4) { x = -100; y -= deep + 6; deep = 0; }
    T.add(w.id, [w.c.x, w.c.y, w.c.z], null, { q: w.q, p: new Vector3(x - w.x, y - w.y, 0.3 - w.z) });
    T.ramps.set(`bend:${w.id}`, [{ t0: -1e9, t1: -1e9, from: 1, to: 1 }]);
    x += w.wide + 9;
    deep = Math.max(deep, w.deep);
  }

  // behind the box: what goes through its back
  rest('jack', -28, 92, turned(0, 0, 0));
  rest('jack-nut', -30, 114, side);
  rest('switch', -2, 116);
  // to the right: the motor and what holds it
  rest('motor-heatsink', 94, -36);
  rest('motor', 156, -66);
  T.add('motor-shaft', middle('motor-shaft'), 'motor');
  rest('bracket', 156, 22);
  rest('hank', 152, -134, turned(-90, 0, 0));
  // further back, and in front: the lid, the arm, the pendulum
  rest('lid', -118, 72);
  rest('arm', 128, 104, over);
  rest('bearing', 170, 86, side);
  rest('as5600', 42, -86, turned(90, 0, 0));
  rest('pendulum', 40, -150, turned(90, 0, 90));
  child('coin', 'pendulum');
  rest('magnet', 96, -150, side);

  // the wires: both ends lie somewhere, and the wire makes its own curve between them
  const lay = (id: string, a: Pose, b: Pose, frame: { a?: string; b?: string } = {}) => {
    for (const [e, at] of [['a', a], ['b', b]] as const) { const t = tip(`${id}.${e}`); T.add(`${id}.${e}`, [t.p.x, t.p.y, t.p.z], frame[e] ?? null, at); }
    const n = NODES[id], h = homes[id], out = new Float64Array(3 * n), gap = long(id) / (n - 1), stiff = STIFF[`${id}.b`] ?? 2, bent = STIFF[`${id}.a`] ?? 2;
    const node = (i: number, e: 'a' | 'b') => apply(T.at(`${id}.${e}`, 0), new Vector3(h[3 * i], h[3 * i + 1], h[3 * i + 2]));
    // the ends as they are, and between them the one curve that is as long as the rest of the wire
    for (let i = 0; i < bent; i++) node(i, 'a').toArray(out, 3 * i);
    for (let i = n - stiff; i < n; i++) node(i, 'b').toArray(out, 3 * i);
    const p0 = node(bent - 1, 'a'), d0 = p0.clone().sub(node(bent - 2, 'a')).normalize(), p1 = node(n - stiff, 'b'), d1 = p1.clone().sub(node(n - stiff + 1, 'b')).normalize();
    const m = n - stiff - bent + 1, L = m * gap;
    const curve = (s: number) => {
      const M = 400, line: Vector3[] = [], run = [0];
      for (let i = 0; i <= M; i++) {
        const t = i / M, r = 1 - t;
        line.push(p0.clone().multiplyScalar(r * r * r + 3 * r * r * t).addScaledVector(d0, 3 * r * r * t * s).addScaledVector(p1, t * t * t + 3 * r * t * t).addScaledVector(d1, 3 * r * t * t * s));
        if (i) run.push(run[i - 1] + line[i].distanceTo(line[i - 1]));
      }
      return { line, run, all: run[M] };
    };
    let lo = 0.1, hi = 4 * L;
    for (let i = 0; i < 40; i++) { const s = (lo + hi) / 2; if (curve(s).all < L) lo = s; else hi = s; }
    const { line, run, all } = curve(lo);
    for (let i = 1, k = 1; i < m; i++) { const want = (all * i) / m; while (run[k] < want) k++; line[k - 1].clone().lerp(line[k], (want - run[k - 1]) / (run[k] - run[k - 1])).toArray(out, 3 * (i + bent - 1)); }
    bench.set(id, out);
  };
  lay('gnd-loop-1', hold('gnd-loop-1.a', [-128, -42, 0.8], [1, 0.3, 0]), hold('gnd-loop-1.b', [-60, -42, 0.8], [-1, 0.3, 0]));
  lay('gnd-loop-2', hold('gnd-loop-2.a', [-128, -29, 0.8], [1, 0.3, 0]), hold('gnd-loop-2.b', [-60, -29, 0.8], [-1, 0.3, 0]));
  lay('gnd-board', hold('gnd-board.a', [-66, -53, 0.8], [-1, 0.2, 0]), hold('gnd-board.b', [-100, -53, 0.8], [1, 0.2, 0]));
  lay('power-switched', hold('power-switched.a', [-72, -16, 1.4], [-1, 0.2, 0]), hold('power-switched.b', [-170, -16, 3], [1, 0.2, 0]));
  lay('power-in', hold('power-in.a', [-60, 146, 2.3], [1, 0.2, 0]), hold('power-in.b', [40, 146, 3], [-1, 0.2, 0]));
  lay('encoder', put(tipAt('encoder.a'), [-126, -76, 0.6]), put(PLUGS, [-122, -150, 5.1], turned(0, 180, 90)));
  const plug = middle('motor-plug'), pins = middle('coil-plug');
  lay('motor-a', put(plug, [68, -108, 2.5], turned(0, 0, 180)), pose(), { b: 'hank' });
  lay('motor-b', pose(), put(pins, [222, -106, 1.3], turned(0, -90, 90)), { a: 'hank' });
  /** The ends of the three ground leads, side by side: first bent up, so that the heat shrink goes on from above. */
  const BEND: P3 = [-8.2, 20.2, 21.2];
  /** In the bend each lead turns a part of the way, so that they stay side by side there. */
  const BENT = [['bunch', 1], ['bunch-2', 0.64], ['bunch-3', 0.2]] as const;
  for (const [id, f] of BENT) T.add(id, BEND, 'base', put(BEND, BEND, turned(74 * f, 0, 0)));
  /** The short lead has no bend to go round: its end stands out a little above the others until they are bent down. */
  const axis = tip('gnd-board.a').d;
  T.add('ahead', BEND, 'bunch', { q: new Quaternion(), p: axis.clone().multiplyScalar(-0.8).add(v3([0.45, 0, 0])) });
  T.centres.set('encoder.b', v3(PLUGS));
  T.centres.set('motor-a.a', v3(plug));
  T.centres.set('motor-b.b', v3(pins));
  child('encoder-socket-power', 'encoder.b');
  child('encoder-socket-i2c', 'encoder.b');
  child('motor-plug', 'motor-a.a');
  child('coil-plug', 'motor-b.b');
  for (const [n, end] of [['in', 'power-in.b'], ['switched', 'power-switched.b']]) { child(`spade-${n}`, end); child(`sleeve-${n}`, end); }
  // the red heat shrink is on its lead from the start, the black one lies beside the leads
  T.add('shrink-plus', [0, 0, 0], 'base');
  T.ramps.set('on:shrink-plus', [{ t0: -1e9, t1: -1e9, from: 1, to: 1 }]);
  T.add('shrink-minus', [0, 0, 0], null, pose([-118, -53, 1.9]));

  // --- helpers ---------------------------------------------------------------------------

  /** Always from the same side; only nearer or further. */
  const view = (at: P3, wide: number, pitch = 32): View => ({ yaw: -36, pitch, at, size: wide });
  /** One after the other, each a little later than the one before. */
  const each = <K,>(list: readonly K[], gap: number, f: (k: K, i: number) => void) => {
    const t = T.clock;
    let end = t;
    list.forEach((k, i) => { T.clock = t + i * gap; f(k, i); end = Math.max(end, T.clock); });
    T.clock = end;
  };
  const under = (a: string, r = 0.88, h = 0.62): Joint => ({ id: `u:${a}`, on: B, at: hole(a, -rig.mm.pcb), dir: [0, 0, -1], r, h });
  const top = (a: string, r = 0.95, h = 0.7): Joint => ({ id: `t:${a}`, on: B, at: hole(a), dir: [0, 0, 1], r, h });
  /** Solder runs onto these joints, one after the other. */
  const solder = (list: Joint[], gap: number, time = 0.25) => {
    list.forEach((j, i) => { joints.push(j); T.ramp(j.id, 1, time, i * gap); });
    T.clock += list.length * gap + time;
  };
  const lug = (id: string, end: string, r: number, h: number): Joint => { const t = tip(end); return { id, on: 'base', at: [t.p.x, t.p.y - 0.4, t.p.z], dir: [0, 0, 1], r, h }; };
  const mb = middle(B), work = (z: number, q = new Quaternion()) => put(mb, [WORK[0], WORK[1], z], q);
  const IN: P3 = [0, 0, 9];

  // --- the board ---------------------------------------------------------------------------

  T.step('overview', () => T.look(view([4, -26, 10], 184, 43), 0));

  T.step('sockets', () => {
    T.look(view([-80, -92, 8], 68, 42));
    T.clock += 0.2;
    T.move(B, { to: work(2.9), lift: 0, time: 0.4 });
    T.clock -= 0.4;
    each(['nano-socket-d', 'nano-socket-a', 'driver-socket-logic', 'driver-socket-motor', 'header-coil', 'cap-electrolytic', 'cap-ceramic'], 0.42, (id) => T.move(id, { parent: B, from: IN, lift: 26, time: 1.1 }));
  });

  T.step('wires', () => {
    T.look(view([-56, -104, 6], 62, 46));
    T.clock += 0.2;
    each(stacked(wires.board), 0.42, (id) => T.move(id, { parent: B, from: [0, 0, 11], lift: 20, time: 1.1 }));
  });

  const LOOPS = ['gnd-loop-2', 'gnd-loop-1'] as const;
  T.step('underside', () => {
    T.look(view([-62, -92, 10], 52, 48));
    T.clock += 0.2;
    T.path(B, [work(48, turned(0, 90, 0)), work(9.6, over)], { time: 1.3 });
    // the pins, then the wires, net by net
    const list: Joint[] = [], done = new Set<string>();
    const pin = (h: string) => { if (!done.has(h)) { done.add(h); list.push(under(h, 0.9, 0.9)); } };
    for (const run of nets(driver)) run.forEach((h, i) => { pin(h); for (const p of run.slice(0, i)) if (linked(driver, p, h)) list.push({ id: `b:${p}-${h}`, on: B, at: hole(p, -rig.mm.pcb), to: hole(h, -rig.mm.pcb), dir: [0, 0, -1], r: 0.6, h: 0.5 }); });
    for (const [row, cols] of [[20, 'EFGHIJKL'], [14, 'HGFEDCBA'], [9, 'EFGHIJKL'], [4, 'LKJIHGFE'], [3, 'GHIJ']] as const) for (const c of cols) pin(`${c}${row}`);
    for (const h of [...rig.wires.flatMap((w) => [w.from, w.to]), 'A4', 'A5', 'C4', 'C5']) pin(h);
    // just as long for either driver: the stored motion of the wires goes with both
    const t0 = T.clock;
    solder(list, 3 / list.length);
    T.clock = t0 + 3.3;
    // it runs up through the holes to the other side
    for (const w of rig.wires) for (const h of [w.from, w.to]) { joints.push(top(h)); const u = T.ramps.get(`u:${h}`)![0]; T.ramps.set(`t:${h}`, [{ ...u, t0: u.t0 + 0.05 }]); }
    // two leads from below
    each(LOOPS, 0.8, (id, i) => {
      const t = T.clock;
      T.move(`${id}.b`, { parent: B, from: [0, 0, -9], lift: 40, time: 1.2 });
      T.clock = t;
      T.move(`${id}.a`, { parent: B, to: stand(`${id}.a`, 0.72, [0.7 - 0.75 * i, -1, -0.06]), lift: 40, time: 1.2 });
      T.dress(id, B, { a: 0.76, b: 1, time: 0.7, after: -0.55 });
      T.clock += 0.2;
    });
    solder(['K19', 'K20'].map((h) => ({ id: `g:${h}`, on: B, at: hole(h, -rig.mm.pcb - 0.2), dir: [0, 0, -1], r: 1.15, h: 0.9 })), 0.2);
    T.path(B, [work(52, turned(0, 270, 0)), work(5.6, turned(0, 360, 0))], { time: 1.9 });
    // and bent up round the edge of the board
    each(LOOPS, 0.15, (id, i) => {
      const t = T.clock;
      T.dress(id, B, { a: 0.5, b: 1, time: 0.6 });
      T.clock = t;
      T.move(`${id}.a`, { to: stand(`${id}.a`, 0.5, [0.06 - 0.23 * i, -0.06, 1]), lift: 0, time: 0.9 });
    });
  });

  T.step('leads', () => {
    T.look(view([-84, -84, 28], 84, 40));
    T.clock += 0.2;
    const t = T.clock;
    // the thick lead stands up by itself
    const here = T.at(B, t), up = compose(here, stand('power-switched.b', 0.06, [0.32, 0.1, 1]));
    T.path('power-switched.b', [hold('power-switched.b', [-122, -30, 104], [0.55, -0.25, -0.8]), up], { time: 1.7 });
    T.fix('power-switched.b', B);
    T.clock = t;
    T.path('power-switched.a', [hold('power-switched.a', [-68, -56, 34], [-0.55, 0.25, 0.8]), compose(here, pose([-1.2, 1.2, 12])), here], { time: 1.7 });
    T.fix('power-switched.a', B);
    T.clock = t + 1.0;
    T.move('gnd-board.b', { parent: B, from: IN, lift: 26, time: 1.3 });
    T.clock = t + 1.0;
    T.move('gnd-board.a', { parent: B, to: stand('gnd-board.a', 0.78, [-0.12, 0.1, 1]), from: IN, lift: 34, time: 1.3 });
    T.dress('gnd-board', B, { a: 0.8, b: 1, time: 0.4, after: -0.4 });
    T.wait(0.1);
    solder([top('A6', 1.35, 1.3), top('C7')], 0.2);
    // four thin wires between the sockets of the Nano
    T.move('encoder.a', { parent: B, from: [0, 0, 26], lift: 40, time: 1.6 });
    T.dress('encoder', B, { a: 0, b: 0.12, time: 0.01 });
    T.wait(0.2);
    solder(['K18', 'J18', 'F19', 'E19'].map((h) => top(h, 0.85, 0.6)), 0.12);
  });

  T.step('modules', () => {
    T.look(view([-44, -92, 16], 66, 38));
    T.clock += 0.2;
    T.move('nano', { parent: B, from: [0, 0, 13], lift: 34, time: 1.4 });
    T.clock -= 0.5;
    T.move(`driver-${driver}`, { parent: B, from: [0, 0, 13], lift: 34, time: 1.4 });
    const all = T.legs.get(`driver-${driver}`)!, twin = driver === 'drv8825' ? 'driver-tmc2209' : 'driver-drv8825';
    T.legs.set(twin, [T.legs.get(twin)![0], ...all.slice(1)]);
  });

  // --- the box -----------------------------------------------------------------------------

  T.step('board-in', () => {
    T.look(view([-22, -26, 40], 122, 38));
    T.clock += 0.2;
    const c = middle('base');
    T.path('base', [put(c, [0, 0, 64], turned(-45, 0, 0)), put(c, [0, 0, 43.8], turned(-90, 0, 0))], { time: 0.9 });
    each(FEET, 0.14, (id) => T.move(id, { parent: 'base', from: [0, 0, -14], lift: 20, time: 0.8 }));
    T.path('base', [put(c, [0, 0, 64], turned(-45, 0, 0)), pose([0, 0, RAISE])], { time: 0.9 });
    // in at a slant, the USB socket into its slot first, then the front down
    const usb: P3 = [-25, 41, 25], tilt = turned(-15, 0, 0), slant: Pose = { q: tilt, p: v3(usb).sub(v3(usb).applyQuaternion(tilt)) };
    const near = (d: P3): Pose => ({ q: tilt, p: slant.p.clone().add(v3(d)) });
    const t = T.clock;
    T.path(B, [put(mb, plus([-36, -44, 118], [0, 0, 0]), turned(-6, 0, 0)), near([1, -9, 62]), near([1, -9, 9]), slant], { parent: 'base', time: 2.4 });
    T.spin(B, [1, 0, 0], 15, 0.6, { about: usb });
    const end = T.clock;
    // the cable goes over the side of the box
    T.clock = t;
    T.path('encoder.b', [put(PLUGS, [-134, -132, 48], turned(0, 180, 60)), put(PLUGS, [-106, -106, 46], turned(0, 180, 16)), put(PLUGS, [-76, -68, 5.1], turned(0, 180, -16))], { time: 2.7 });
    T.clock = end;
    T.dress('encoder', 'base', { a: 0, b: 0.12, time: 0.01 });
    T.dress('encoder', 'base', { a: 0.12, b: 0.19, time: 0.7 });
    T.wait(0.9);
  });

  T.step('jack', () => {
    T.look(view([-4, 24, 38], 84, 46));
    T.clock += 0.2;
    T.move('jack', { parent: 'base', from: [0, 24, 0], lift: 20, time: 1.3 });
    T.clock -= 0.3;
    T.path('jack-nut', [put(middle('jack-nut'), [-4.2, 66, 104], side), put(middle('jack-nut'), [-4.2, 28.4, 92]), pose([0, -9, 8]), pose([0, -9, 0])], { parent: 'base', time: 1.7 });
    T.spin('jack-nut', [0, -1, 0], 900, 0.9, { shift: [0, 9, 0] });
    T.move('switch', { parent: 'base', from: [0, 26, 0], lift: 20, time: 1.3 });
  });

  const cover = (id: string) => {
    T.ramp(`over:${id}`, 1, 0.5);
    T.ramp(`shrink:${id}`, 1, 0.4, 0.55);
    T.clock += 0.95;
  };
  const THREE = ['gnd-board', 'gnd-loop-2', 'gnd-loop-1'] as const;           // from the driver outwards
  T.step('power', () => {
    T.look(view([0, 4, 36], 72, 52));
    T.clock += 0.2;
    // the three ground leads side by side, the heat shrink over them, then bent down onto the outer contact
    const first = new Vector3();
    for (const id of THREE) first.addScaledVector(tip(`${id}.a`).p, 1 / 3);
    each(THREE, 0.9, (id) => {
      // held taut over its place, then let down: a slack one would lie on the driver
      const way: P3[] = id === 'gnd-board' ? [[-2, 3.8, -3.2], [-1.2, 0.5, -0.2]] : [[-2.5, 8.8, 5.6], [-2.2, 2.5, 1.5]];
      T.path(`${id}.a`, [...way.map((p) => pose(p)), pose()], { parent: id === 'gnd-board' ? 'ahead' : 'bunch', time: 1.2 });
      const parts: [string, number][] = id === 'gnd-board' ? [['ahead', 13], ['base', 1e3]] : [['bunch', 9.7], ['bunch-2', 12.5], ['bunch-3', 15.3], ['base', 1e3]];
      parts.forEach(([frame, to], i) => T.dress(id, frame, { a: i ? (parts[i - 1][1] + 0.01) / long(id) : 0, b: Math.min(1, to / long(id)), ...(id === 'gnd-board' ? { time: 0.5, after: -0.53 - 0.5 * i } : { time: 1.0, after: -0.8 }) }));
    });
    const over = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), axis), off = (mm: number) => ({ q: over, p: first.clone().addScaledVector(axis, -mm) });
    T.ramp('gather:shrink-minus', 1, 0.01);
    const s = SLEEVES[0];
    const lift = compose(inverse(T.at('bunch', T.clock)), pose([-96, -44, 84]));           // over the encoder cable
    T.path(s.id, [{ q: over, p: lift.p }, off(s.length + 44), off(s.length + 6)], { parent: 'bunch', time: 1.7 });
    T.ramp(`on:${s.id}`, 1, 0.6);
    T.wait(0.7);
    const down = T.clock;
    for (const [id, f] of BENT) { T.clock = down; T.spin(id, [1, 0, 0], -74 * f, 0.8, { about: BEND }); }
    T.clock = down;
    T.path('ahead', [pose()], { time: 0.8 });
    for (const id of THREE) { T.fix(`${id}.a`, 'base'); T.dress(id, 'base', { time: 0.3 }); }
    solder([lug('lug-minus', 'gnd-board.a', 1.15, 1.0)], 0.1, 0.35);
    cover('shrink-minus');
    // the red lead: one end to the centre contact, the rest of it held up out of the way
    const t = T.clock;
    T.path('power-in.a', [hold('power-in.a', [-16, 66, 112], [0.6, 0.2, -0.3]), pose([-4, -30, 46]), pose([0, -8, 11]), pose()], { parent: 'base', time: 2.2 });
    T.dress('power-in', 'base', { a: 0, b: 0.12, time: 0.6, after: -0.6 });
    T.clock = t;
    T.path('power-in.b', [hold('power-in.b', [-50, 34, 114], [0.6, -0.4, -0.5]), hold('power-in.b', [22, -32, 86], [-0.35, 0.6, -0.5])], { parent: 'base', time: 2.2 });
    solder([lug('lug-plus', 'power-in.a', 1.25, 1.1)], 0.1, 0.35);
    cover('shrink-plus');
    // then round the box and onto the lower blade of the switch
    const r = T.clock;
    T.path('power-in.b', [hold('power-in.b', [28, -20, 74], [-0.75, -0.3, 0.4]), pose([2, -14, 14]), pose([0, -11, 0]), pose()], { parent: 'base', time: 2.2 });
    T.clock = r;
    T.dress('power-in', 'base', { a: 0, b: 1, time: 1.3, after: 0.9 });
    T.clock = r + 2.2;
    // and the lead that stands in the box, bent round to the other contact
    const u = T.clock;
    T.path('power-switched.b', [hold('power-switched.b', [14, -22, 74], [-0.6, 0.6, -0.1]), pose([2, -14, 14]), pose([0, -11, 0]), pose()], { parent: 'base', time: 2.0 });
    T.clock = u;
    T.dress('power-switched', 'base', { a: 0, b: 1, time: 1.25, after: 0.9 });
    T.clock = u + 2.0;
  });

  T.step('current', () => { T.look(view([-1, 14, 26], 40, 56)); T.wait(1.1); });

  // --- the motor -----------------------------------------------------------------------------

  T.step('motor', () => {
    T.look(view([126, -26, 26], 112, 38));
    T.clock += 0.2;
    T.move('motor', { parent: 'bracket', from: [0, 0, 24], lift: 40, time: 1.4 });
    T.wait(0.1);
    // down onto the sticky pad
    T.move('bracket', { parent: 'motor-heatsink', from: [0, 0, 16], lift: 24, time: 1.4 });
    T.wait(0.1);
    T.fix('bracket', null);
    T.fix('motor-heatsink', 'bracket');
  });

  T.step('motor-cable', () => {
    T.look(view([20, -34, 34], 104, 42));
    T.clock += 0.2;
    // all of it over the box, its two ends bent up on the way, and straight down
    const t = T.clock;
    T.path('hank', [put(middle('hank'), [92, -84, 122], turned(-50, 0, 0)), pose([0, -2.5, 84])], { parent: 'base', time: 1.8 });
    T.clock = t + 0.2;
    T.path('motor-b.b', [put(pins, [52, -4, 44], turned(0, -30, 0)), pose()], { parent: 'hank', time: 1.5 });
    T.dress('motor-b', 'hank', { a: 0, b: 1, time: 0.9, after: -0.75 });
    T.clock = t + 0.2;
    T.path('motor-a.a', [put(plug, [-32, -17, 60], turned(0, 90, 0))], { parent: 'hank', time: 1.5 });
    T.dress('motor-a', 'hank', { a: 0.42, b: 1, time: 0.9, after: -0.75 });
    T.clock = t + 1.9;
    T.path('hank', [pose([-1.2, -0.8, 30]), pose([-1.6, -2.2, 18]), pose([0, 0, 9]), pose()], { time: 1.4 });
    T.fix('motor-b.b', 'base');
    T.fix('motor-a.a', 'base');
    for (const id of ['motor-a', 'motor-b']) T.dress(id, 'base', { a: id === 'motor-a' ? 0.42 : 0, b: 1, time: 0.01 });
    T.wait(0.2);
  });

  T.step('motor-in', () => {
    T.look(view([10, -6, 62], 96, 36));
    T.clock += 0.2;
    const m = middle('bracket');
    T.path('bracket', [put(m, [84, -40, 118]), put(m, [30, -14, 122]), pose([0, 0, 39])], { parent: 'base', time: 1.8 });
    T.dress('motor-a', 'base', { a: 0.42, b: 0.92, k: 0, time: 0.7 });
    T.path('motor-a.a', [put(plug, [-37, -22, 80], turned(0, 70, 0)), put(plug, [-38.5, -10, 95.5], turned(0, 15, 0)), pose([-7, 0, 39])], { parent: 'base', time: 1.0 });
    T.fix('motor-a.a', 'bracket');
    T.dress('motor-a', 'bracket', { a: 0, b: 0.28, time: 0.6, after: 0.2 });
    T.move('motor-a.a', { to: pose(), lift: 0, time: 0.4 });
    T.wait(0.3);
    T.dress('motor-a', 'base', { a: 0.28, b: 1, time: 1.5 });
    T.move('bracket', { to: pose(), lift: 0, time: 1.5 });
    T.dress('motor-a', 'base', { time: 0.01 });
  });

  // --- lid, arm, pendulum ------------------------------------------------------------------------

  /** Where the plugs hang in front of the box. */
  const HANG: P3 = [-30, -57, 66];
  T.step('lid', () => {
    T.look(view([-6, 4, 108], 124, 26));
    T.clock += 0.2;
    // the cable is held up straight, and the lid goes down over it
    const m = middle('lid'), t = T.clock, UP = turned(-90, 0, 180);
    T.path('encoder.b', [put(PLUGS, [-66, -22, 122], turned(-20, 180, -14)), put(PLUGS, [0, 19, 201], UP)], { parent: 'base', time: 1.5 });
    T.dress('encoder', 'base', { a: 0.19, b: 0.43, time: 1.0, after: -0.8 });
    T.clock = t + 0.6;
    T.path('lid', [put(m, [-96, 62, 190]), pose([0, 19, 158])], { parent: 'base', time: 1.5 });
    T.move('lid', { to: pose([0, 19, 24]), lift: 0, time: 1.5 });
    // it slides, so that the cable runs along the slit into the post, and goes down
    T.move('lid', { to: pose([0, 0, 24]), lift: 0, time: 0.8 });
    T.move('lid', { to: pose(), lift: 0, time: 1.2 });
    T.dress('encoder', 'base', { a: 0.43, b: LOOP, time: 0.9, after: -1.3 });
    T.look(view([0, -14, 62], 98, 32), 1.4);
    T.path('encoder.b', [put(PLUGS, [-14, -8, 176], turned(-55, 0, 180)), put(PLUGS, [-26, -46, 118], turned(-20, 0, 180)), put(PLUGS, HANG, over)], { parent: 'base', time: 1.4 });
  });

  /** On its back on the lid. */
  const LAID: Pose = { q: over, p: new Vector3(27.5, 0, 72.3 + 103) };
  T.step('sensor', () => {
    T.look(view([2, -18, 80], 84, 36));
    T.clock += 0.2;
    T.path('bearing', [pose([0, -30, 0]), pose([0, -14, 0]), pose()], { parent: 'arm', time: 1.3 });
    // the arm lies on its back on the lid, so that its pocket is open to the top
    const m = middle('arm');
    T.path('arm', [put(m, [100, 24, 104], over), put(m, [46, -14, 116], over), LAID], { parent: 'base', time: 1.6 });
    T.move('as5600', { parent: 'encoder.b', from: [0, -18, 0], lift: 30, time: 1.5 });
    T.wait(0.1);
    // over the shaft and into the pocket
    T.path('encoder.b', [put(PLUGS, [-26, -54, 112], over), put(PLUGS, [4, -46, 128], over), compose(LAID, pose([0, 0, -27]))], { parent: 'base', time: 1.8 });
    // the cable is held over its groove, then both go in together
    T.clock -= 0.8;
    T.dress('encoder', 'arm', { a: GROOVE, b: 0.89, k: 1, time: 0.9, rise: -27 });
    T.wait(0.95);
    const s = T.clock;
    T.move('encoder.b', { to: LAID, lift: 0, time: 0.9 });
    T.clock = s;
    T.dress('encoder', 'arm', { a: GROOVE, b: 1, k: 1, time: 0.9 });
    T.wait(0.95);
    T.fix('encoder.b', 'arm');
  });

  T.step('arm-on', () => {
    T.look(view([2, -14, 82], 82, 28));
    T.clock += 0.2;
    const c = middle('arm'), roll = (deg: number) => turned(0, deg, 0), t = T.clock;
    T.path('arm', [put(c, [21, c[1], 106], roll(205)), put(c, [7, c[1], 124], roll(285)), put(c, [0, c[1], c[2] + 22], roll(360))], { parent: 'motor-shaft', time: 1.7 });
    T.move('arm', { to: pose(), lift: 0, time: 0.9 });
    T.clock = t + 1.8;
    T.dress('encoder', 'base', { a: LOOP, b: GROOVE, k: 1, time: 0.8 });
    T.clock = t + 2.6;
  });

  T.step('pendulum', () => {
    T.look(view([2, -22, 60], 100, 26));
    T.clock += 0.2;
    T.move('magnet', { parent: 'pendulum', from: [0, 9, 0], lift: 14, time: 0.9 });
    T.move('pendulum', { parent: 'arm', from: [0, -26, 0], lift: 46, time: 1.9 });
  });
  T.step('finished', () => { T.look(view([0, -10, 66], 96, 20)); T.wait(0.8); });

  return { time: T, joints, sleeves: SLEEVES, bench };
}
