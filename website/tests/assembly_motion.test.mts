/**
 * Plays the whole assembly, wires included, the way the page does, and looks for
 * what could not happen on a real bench. No browser, about half a minute.
 *
 *   node tests/assembly_motion.test.mts
 *
 * Whether parts pass through each other needs the exact shapes, and Blender:
 * that is scripts/assembly_models/motion.py.
 */
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { makeBuild, type WireFile } from '../src/assembly/build.ts';
import { Cables } from '../src/assembly/cables.ts';
import { playThrough } from '../scripts/assembly_rest.mts';
import rig from '../src/assembly/rig.json' with { type: 'json' };
import type { Pose } from '../src/assembly/timeline.ts';

let failures = 0;
function check(name: string, problems: string[]) {
  if (!problems.length) return console.log(`  ok   ${name}`);
  failures += 1;
  console.log(`  FAIL ${name}\n       ${[...new Set(problems)].slice(0, 12).join('\n       ')}`);
}

const TOOLS = ['holder', 'jaw-left', 'jaw-right', 'iron', 'iron-rest', 'solder-spool', 'feed', 'screwdriver'];
const size = rig.size as unknown as Record<string, number[]>;
const corners = (id: string) => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => new Vector3(size[id][k & 1 ? 3 : 0], size[id][k & 2 ? 4 : 1], size[id][k & 4 ? 5 : 2]));
const put = (o: Pose, v: Vector3) => v.clone().applyQuaternion(o.q).add(o.p);
const parts = Object.keys(size).filter((id) => !id.startsWith('driver-tmc'));

const jumps: string[] = [], stretched: string[] = [], sunk: string[] = [], whipped: string[] = [], astray: string[] = [];
const was = new Map<string, Vector3[]>(), ropeWas = new Map<string, Float64Array>(), top = { jump: 0, stretch: 0, stretches: 0, low: 0, whip: 0 };
let known: string[] = [], bad = new Map<string, number>();

const { rest, build } = playThrough((t, b, cables) => {
  if (!known.length) known = parts.filter((id) => b.time.legs.has(id));
  for (const id of known) {
    const now = corners(id).map((c) => put(cables.pose(id, t), c)), old = was.get(id);
    const far = old ? Math.max(...now.map((c, i) => c.distanceTo(old[i]))) : 0;
    top.jump = Math.max(top.jump, far);
    if (far > 14) jumps.push(`${id} by ${far.toFixed(0)} mm at ${t.toFixed(2)} s`);
    was.set(id, now);
  }
  for (const r of cables.ropes.all) {
    let long = 0, low = 1e9, whip = 0;
    const old = ropeWas.get(r.id);
    for (let i = 0; i < r.n; i++) {
      low = Math.min(low, r.x[3 * i + 2]);
      if (i) long = Math.max(long, Math.hypot(r.x[3 * i] - r.x[3 * i - 3], r.x[3 * i + 1] - r.x[3 * i - 2], r.x[3 * i + 2] - r.x[3 * i - 1]) / r.gap);
      if (old) whip = Math.max(whip, Math.hypot(r.x[3 * i] - old[3 * i], r.x[3 * i + 1] - old[3 * i + 1], r.x[3 * i + 2] - old[3 * i + 2]));
    }
    // Between two points 3 mm apart, for a moment, it cannot be seen; for longer it can.
    bad.set(r.id, long > 1.35 ? (bad.get(r.id) ?? 0) + 1 : 0);
    if (bad.get(r.id)! >= 20 || long > 1.6) stretched.push(`${r.id} x${long.toFixed(2)} at ${t.toFixed(2)} s`);
    if (low < -0.2) sunk.push(`${r.id} ${low.toFixed(1)} mm at ${t.toFixed(2)} s`);
    if (whip > 22) whipped.push(`${r.id} by ${whip.toFixed(0)} mm at ${t.toFixed(2)} s`);
    top.stretch = Math.max(top.stretch, long);
    top.low = Math.min(top.low, low);
    top.whip = Math.max(top.whip, whip);
    ropeWas.set(r.id, r.x.slice());
  }
});

const T = build.time;
check('every part of the model has a place from the first moment on', parts.filter((id) => !T.legs.has(id)));
check(`no part jumps (at most ${top.jump.toFixed(1)} mm in a hundredth of a second)`, jumps);
check(`no wire gets longer than it is (at most x${top.stretch.toFixed(2)}, for a moment)`, stretched);
check(`no wire sinks into the bench (lowest ${top.low.toFixed(2)} mm)`, sunk);
check(`no wire whips about (at most ${top.whip.toFixed(1)} mm in a hundredth of a second)`, whipped);

const last = T.spans.find((s) => s.id === 'hand-checks')!.t0, base = T.at('base', last);
for (const id of parts.filter((p) => T.legs.has(p) && !TOOLS.includes(p))) {
  const o = T.at(id, last), off = Math.max(...corners(id).map((c) => put(o, c).distanceTo(put(base, c))));
  if (off > 0.05) astray.push(`${id} is ${off.toFixed(2)} mm off`);
}
check('at the end every part is in its place in the rig', astray);

const stored = JSON.parse(readFileSync(new URL('../public/assembly/rest.json', import.meta.url), 'utf8'));
// Not to the last digit: another processor rounds a little differently, and a rope remembers it.
const apart = (a: Record<string, number[]>, b: Record<string, number[]> | undefined) =>
  Math.max(...Object.keys(a).map((id) => (b?.[id]?.length === a[id].length ? Math.max(...a[id].map((x, i) => Math.abs(x - b[id][i]))) / 100 : Infinity)));
check('rest.json is up to date (else run scripts/assembly_rest.mts)', Object.keys(rest).filter((id) => apart(rest[id], stored[id]) > 1));

// Back, and from one step to a far one: time runs fast, then the wires are led to where they belong.
const adrift: string[] = [];
const file = JSON.parse(readFileSync(new URL('../public/assembly/wires.json', import.meta.url), 'utf8')) as WireFile;
for (const [from, to] of [['board-in', 'feet'], ['finished', 'board-in'], ['overview', 'lid'], ['sensor', 'bearing'], ['lid', 'power']]) {
  const other = makeBuild(file, 'drv8825'), cables = new Cables(other, file), dt = 1 / 60;
  const end = (id: string) => other.time.spans.find((s) => s.id === id)!.t1;
  const far = end(to) - end(from), pace = Math.abs(far) / Math.min(2.6, 0.7 + Math.abs(far) / 22);
  cables.reset(end(from), stored[from]);
  for (let t = end(from); Math.abs(t - end(to)) > pace * dt; t += Math.sign(far) * pace * dt) cables.step(t, dt);
  cables.leadTo(stored[to]);
  for (let i = 0; i < 90; i++) cables.step(end(to), dt);
  const off = apart(cables.store(), stored[to]);
  if (cables.led || off > 4) adrift.push(`${from} to ${to}: ${off.toFixed(1)} mm off`);
}
check('after going back or far ahead the wires lie as if it had been done by hand', adrift);

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
