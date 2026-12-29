/**
 * Writes where every part is at every moment of the story, and where every wire
 * is drawn to, for assembly_models/bake.py to work the wires out and check them.
 *
 *     node scripts/assembly_story.mts out.json
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Quaternion, Vector3 } from 'three';
import { SLEEVES, STIFF, type WireFile } from '../src/assembly/build.ts';
import { Cables, type Rope } from '../src/assembly/cables.ts';
import { LOOP, makeStory } from '../src/assembly/story.ts';

/** Half the thickness of a rope in its place: some lie flatter there than loose, and some have their heat shrink on. */
const flat = (r: Rope, i: number) => {
  if (r.id.startsWith('motor')) return 0.66;
  if (r.id === 'encoder') return i > 0.67 * r.n ? 0.5 : r.r;
  const s = SLEEVES.find((x) => x.ropes.includes(r.id));
  return s && s.ropes.length === 1 && i * r.gap < s.length + 1 ? s.stops[2][1] : r.r;
};

/** Moments a second. */
export const RATE = 30;

/** The story in full, and `of`, its fingerprint: motion.json carries it on, so that a test can tell which story it was made for. */
export function tell() {
  const file = JSON.parse(readFileSync(new URL('../public/assembly/wires.json', import.meta.url), 'utf8')) as WireFile;
  const build = makeStory(file, 'drv8825'), cables = new Cables(build, file), T = build.time;
  const round = (x: number) => Math.round(x * 1e4) / 1e4;
  const ids = [...T.legs.keys()].filter((id) => !/\.[ab]$/.test(id) && !(id in file.board));
  /** The last bit of a wire goes with what it is fixed to. */
  const stiff = (r: { id: string; n: number; home: Float64Array }, e: 'a' | 'b', t: number) => {
    const o = cables.pose(`${r.id}.${e}`, t), many = STIFF[`${r.id}.${e}`] ?? 2;
    return Array.from({ length: many }, (_, k) => { const i = 3 * (e === 'a' ? k : r.n - 1 - k); return new Vector3(r.home[i], r.home[i + 1], r.home[i + 2]).applyQuaternion(o.q).add(o.p).toArray().map(round); });
  };
  const shot = (t: number, step: string, more: object = {}) => {
    cables.place(t);
    const ropes = Object.fromEntries(cables.ropes.map((r) => [r.id, {
      aim: Array.from(r.aim, round), pull: Array.from(r.pull, round), a: stiff(r, 'a', t), b: stiff(r, 'b', t),
    }]));
    const at = Object.fromEntries(ids.map((id) => { const o = cables.pose(id, t); return [id, [o.p.x, o.p.y, o.p.z, o.q.w, o.q.x, o.q.y, o.q.z].map(round)]; }));
    return { t: round(t), step, at, ropes, moving: ids.filter((id) => T.moving(id, t)), ...more };
  };
  const frames: unknown[] = [];
  for (const s of T.spans) for (let i = 0, n = Math.max(1, Math.ceil((s.t1 - s.t0) * RATE)); i <= n; i++) frames.push(shot(s.t0 + ((s.t1 - s.t0) * i) / n, s.id));
  // the finished rig with its arm turned, both ways
  const swing: unknown[] = [], end = T.spans[T.spans.length - 1].t1;
  T.dresses.set('encoder', T.dresses.get('encoder')!.filter((d) => d.a !== LOOP));        // the loop beside the post is free
  for (const way of [1, -1]) for (let a = 0; a <= 114; a += 2) {
    T.extra.set('motor-shaft', { p: new Vector3(), q: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (way * a * Math.PI) / 180) });
    swing.push(shot(end, 'swing', { angle: way * a, moving: ['arm', 'bearing', 'as5600', 'pendulum', 'motor-shaft'] }));
  }
  const ropes = Object.fromEntries(cables.ropes.map((r) => [r.id, { gap: r.gap, r: Array.from({ length: r.n }, (_, i) => round(cables.room(r, i))), flat: Array.from({ length: r.n }, (_, i) => round(flat(r, i))), start: Array.from(build.bench.get(r.id)!, round) }]));
  const story = { frames, swing, ropes };
  return { of: createHash('sha256').update(JSON.stringify(story)).digest('hex').slice(0, 16), ...story };
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const story = tell();
  writeFileSync(process.argv[2], JSON.stringify(story));
  console.log(`${story.frames.length} moments, story ${story.of}`);
}
