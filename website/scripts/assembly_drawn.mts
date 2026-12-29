/**
 * Writes every wire exactly as the page draws it, and where every part is, for
 * assembly_models/look.py to look for wires that go through anything.
 *
 *     node scripts/assembly_drawn.mts out.jsonl [moments a second]
 *
 * One line for each moment, sixty a second unless told otherwise: as many as the page draws.
 */
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { Quaternion, Vector3 } from 'three';
import { type WireFile } from '../src/assembly/build.ts';
import { Cables, type Motion } from '../src/assembly/cables.ts';
import { makeStory } from '../src/assembly/story.ts';
import { DRIVERS } from '../src/assembly/steps.ts';

const read = (f: string) => JSON.parse(readFileSync(new URL(`../public/assembly/${f}`, import.meta.url), 'utf8'));
const file = read('wires.json') as WireFile, motion = read('motion.json') as Motion;
const build = makeStory(file, DRIVERS[0].id), cables = new Cables(build, file, motion), T = build.time, rate = Number(process.argv[3] ?? 60), out = openSync(process.argv[2], 'w');
const parts = [...T.legs.keys()].filter((id) => !/\.[ab]$/.test(id) && !(id in file.board));
const round = (x: number) => Math.round(x * 1e3) / 1e3;
let moments = 0;
const shot = (t: number, step: string, arm = 0) => {
  cables.place(t, arm);
  cables.draw(t);
  moments++;
  writeSync(out, `${JSON.stringify({
    t: round(t), step,
    at: Object.fromEntries(parts.map((id) => { const o = cables.pose(id, t); return [id, [o.p.x, o.p.y, o.p.z, o.q.w, o.q.x, o.q.y, o.q.z]]; })),
    wires: cables.strands.map((s) => ({ id: s.rope?.startsWith('motor') ? `${s.rope}/${s.id}` : s.id, bare: s.cover === 'tin', ends: s.ends, at: Array.from(s.at, round) })),
  })}\n`);
};
for (const s of T.spans) for (let i = 1, n = Math.max(1, Math.ceil((s.t1 - s.t0) * rate)); i <= n; i++) shot(s.t0 + ((s.t1 - s.t0) * i) / n, s.id);
// the finished rig with its arm turned by hand, all the way to either side
for (const a of motion.swing.angle) {
  T.extra.set('motor-shaft', { p: new Vector3(), q: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (a * Math.PI) / 180) });
  shot(T.spans[T.spans.length - 1].t1, `arm at ${a}`, a);
}
closeSync(out);
console.log(`${moments} moments`);
