/**
 * Plays the whole assembly, wires included, the way the page does: the timeline
 * moves the parts and the stored motion shapes the wires. No browser.
 *
 *   node tests/assembly_motion.test.mts
 *
 * Whether things pass through each other needs the exact shapes, and Blender:
 * scripts/assembly_models/bake.py checks that when it works the wires out.
 */
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { LOOSE, type WireFile } from '../src/assembly/build.ts';
import { Cables, type Motion } from '../src/assembly/cables.ts';
import { makeStory } from '../src/assembly/story.ts';
import { DRIVERS } from '../src/assembly/steps.ts';
import rig from '../src/assembly/rig.json' with { type: 'json' };
import type { Pose } from '../src/assembly/timeline.ts';
import { tell } from '../scripts/assembly_story.mts';

let failures = 0;
function check(name: string, problems: string[]) {
  if (!problems.length) return console.log(`  ok   ${name}`);
  failures += 1;
  console.log(`  FAIL ${name}\n       ${[...new Set(problems)].slice(0, 12).join('\n       ')}`);
}

const asset = (name: string) => readFileSync(new URL(`../public/assembly/${name}`, import.meta.url));
const file = JSON.parse(asset('wires.json').toString('utf8')) as WireFile;
const motion = JSON.parse(asset('motion.json').toString('utf8')) as Motion;
const glb = asset('rig.glb');
const parts: string[] = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8')).nodes.map((n: { name: string }) => n.name);

const size = rig.size as unknown as Record<string, number[]>;
const corners = (id: string) => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => new Vector3(size[id][k & 1 ? 3 : 0], size[id][k & 2 ? 4 : 1], size[id][k & 4 ? 5 : 2]));
const put = (o: Pose, v: Vector3) => v.clone().applyQuaternion(o.q).add(o.p);

const build = makeStory(file, 'drv8825'), T = build.time, end = T.spans[T.spans.length - 1].t1;

const homeless: string[] = [], jumps: string[] = [], astray: string[] = [];
let jump = 0;
for (const { id: driver } of DRIVERS) {
  const time = makeStory(file, driver).time;
  homeless.push(...parts.filter((id) => !time.legs.has(id)));
  const was = new Map<string, Vector3[]>();
  for (let i = 0; i * 0.01 <= end; i++) {
    const t = i * 0.01, seen = new Map<string, Pose>();
    for (const id of parts.filter((p) => time.legs.has(p))) {
      const o = time.at(id, t, seen), now = corners(id).map((c) => put(o, c)), old = was.get(id);
      const far = old ? Math.max(...now.map((c, k) => c.distanceTo(old[k]))) : 0;
      jump = Math.max(jump, far);
      if (far > 14) jumps.push(`${driver}: ${id} by ${far.toFixed(0)} mm at ${t.toFixed(2)} s`);
      was.set(id, now);
    }
  }
  const base = time.at('base', end);
  for (const id of parts.filter((p) => time.legs.has(p))) {
    const o = time.at(id, end), home = corners(id).map((c) => put(base, c));
    // the nut is screwed on by turns and halves: any corner of the hexagon will do
    const off = Math.max(...corners(id).map((c, k) => (id === 'jack-nut' ? Math.min(...home.map((h) => h.distanceTo(put(o, c)))) : home[k].distanceTo(put(o, c)))));
    if (off > 0.05) astray.push(`${driver}: ${id} is ${off.toFixed(2)} mm off`);
  }
}
check('every part of the model has a place from the first moment on', homeless);
check(`no part jumps (at most ${jump.toFixed(1)} mm in a hundredth of a second)`, jumps);
check('at the end every part is in its place in the rig', astray);

// the stored motion of the wires serves both drivers
const other = makeStory(file, 'tmc2209').time;
const spans = (time: typeof T) => time.spans.map((s) => `${s.id} ${s.t0.toFixed(3)} to ${s.t1.toFixed(3)}`);
check('both drivers take exactly as long, step by step', spans(T).filter((s, i) => s !== spans(other)[i]).concat(T.clock === other.clock ? [] : [`${T.clock} s and ${other.clock} s`]));

check('motion.json has every loose wire, up to the last moment of the story', LOOSE.flatMap((id) => {
  const keys = motion.ropes[id]?.t;
  if (!keys) return [`${id} is missing`];
  return keys[0] <= 0.002 && keys[keys.length - 1] >= end - 0.002 ? [] : [`${id} runs from ${keys[0]} to ${keys[keys.length - 1]} s, the story to ${end.toFixed(3)} s`];
}));

const { of } = tell();
check('motion.json was made for this very story, else run scripts/assembly_story.mts and assembly_models/bake.py', motion.of === of ? [] : [`the story is ${of}, motion.json is for ${motion.of}`]);

const cables = new Cables(build, file, motion);
const stretched: string[] = [], sunk: string[] = [], whipped: string[] = [], loose: string[] = [];
const was = new Map<string, Float64Array>(), top = { stretch: 0, low: 1e9, whip: 0, off: 0 };

/** How far the ends of the wires, as they are placed now, are from where they are held. */
const ends = (t: number) => cables.ropes.flatMap(({ id, n, x, home }) => ([['a', 0], ['b', n - 1]] as const).map(([e, k]) => {
  const held = put(cables.pose(`${id}.${e}`, t), new Vector3(home[3 * k], home[3 * k + 1], home[3 * k + 2]));
  return { end: `${id}.${e}`, off: held.distanceTo(new Vector3(x[3 * k], x[3 * k + 1], x[3 * k + 2])) };
}));

for (let i = 0; i / 60 <= end; i++) {
  const t = i / 60;
  cables.place(t);
  for (const r of cables.ropes) {
    const { id, n, x, gap } = r, old = was.get(id), links: number[] = [];
    let low = 1e9, whip = 0, long = 0;
    for (let k = 0; k < n; k++) {
      low = Math.min(low, x[3 * k + 2]);
      if (k) links.push(Math.hypot(x[3 * k] - x[3 * k - 3], x[3 * k + 1] - x[3 * k - 2], x[3 * k + 2] - x[3 * k - 1]) / gap);
      if (old) whip = Math.max(whip, Math.hypot(x[3 * k] - old[3 * k], x[3 * k + 1] - old[3 * k + 1], x[3 * k + 2] - old[3 * k + 2]));
    }
    // over four links: a single one is too short to see
    for (let k = 3; k < links.length; k++) long = Math.max(long, (links[k - 3] + links[k - 2] + links[k - 1] + links[k]) / 4);
    if (long > 1.15) stretched.push(`${id} x${long.toFixed(2)} at ${t.toFixed(2)} s`);
    if (low < 0) sunk.push(`${id} ${low.toFixed(1)} mm at ${t.toFixed(2)} s`);
    if (whip > 15) whipped.push(`${id} by ${whip.toFixed(0)} mm at ${t.toFixed(2)} s`);
    top.stretch = Math.max(top.stretch, long);
    top.low = Math.min(top.low, low);
    top.whip = Math.max(top.whip, whip);
    was.set(id, x.slice());
  }
  for (const { end: id, off } of ends(t)) {
    top.off = Math.max(top.off, off);
    if (!(off <= 0.05)) loose.push(`${id} is ${off.toFixed(1)} mm from where it is held at ${t.toFixed(2)} s`);
  }
}
check(`no wire gets longer than it is (at most x${top.stretch.toFixed(2)})`, stretched);
check(`no wire sinks into the mat (lowest ${top.low.toFixed(2)} mm)`, sunk);
check(`no wire whips about (at most ${top.whip.toFixed(1)} mm in a sixtieth of a second)`, whipped);
check(`both ends of every wire are where they are held, at all times (within ${top.off.toFixed(2)} mm)`, loose);

// Playing up to a moment, or going straight to it: the same picture.
const differ: string[] = [];
const played = new Cables(build, file, motion);
let at = 0;
for (const s of T.spans) {
  for (; at < s.t1; at = Math.min(s.t1, at + 0.1)) { played.place(at); played.draw(at); }
  played.place(at);
  played.draw(at);
  const straight = new Cables(build, file, motion);
  straight.place(at);
  straight.draw(at);
  // twisted wires remember which way round they turned, to within less than a wire is thick
  straight.strands.forEach((y, k) => {
    const x = played.strands[k], off = y.at.reduce((far, v, i) => Math.max(far, Math.abs(v - x.at[i])), 0);
    if (off > 1) differ.push(`${y.id} at the end of "${s.id}": ${off.toFixed(2)} mm`);
  });
}
check('going straight to a moment shows the same as playing up to it', differ);

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
