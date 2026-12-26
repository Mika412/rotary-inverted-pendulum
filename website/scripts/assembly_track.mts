/**
 * Writes where every part and every wire is during the whole build, for
 * assembly_models/motion.py to look for things that pass through each other.
 *
 *     node scripts/assembly_track.mts out.json [samples per second]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { LOOSE, makeBuild, type WireFile } from '../src/assembly/build.ts';
import { Cables } from '../src/assembly/cables.ts';

const [out, rate = '10'] = process.argv.slice(2);
const file = JSON.parse(readFileSync(new URL('../public/assembly/wires.json', import.meta.url), 'utf8')) as WireFile;
const build = makeBuild(file, 'drv8825'), cables = new Cables(build, file), T = build.time;
const dt = 1 / 120, every = Math.round(120 / Number(rate)), round = (x: number) => Math.round(x * 1e4) / 1e4;
const ids = [...T.legs.keys()].filter((id) => !/\.[ab]$/.test(id) && !['turn', 'ring'].includes(id) && !(id in file.board));
const frames: unknown[] = [];
cables.reset(0);
for (let i = 0; i < 180; i++) cables.step(0, dt);                      // everything has come to rest on the bench
let n = 0;
for (const s of T.spans) {
  for (let t = s.t0; t < s.t1; t += dt) {
    cables.step(t, dt);
    if (n++ % every) continue;
    const at = Object.fromEntries(ids.map((id) => { const o = cables.pose(id, t); return [id, [o.p.x, o.p.y, o.p.z, o.q.w, o.q.x, o.q.y, o.q.z].map(round)]; }));
    const ropes = Object.fromEntries(cables.ropes.all.map((r) => [r.id, Array.from(r.x, (x) => Math.round(x * 100) / 100)]));
    frames.push({ t: round(t), step: s.id, at, ropes, moving: ids.filter((id) => T.moving(id, t)) });
  }
}
writeFileSync(out, JSON.stringify({ frames, gap: Object.fromEntries(cables.ropes.all.map((r) => [r.id, r.gap])), loose: LOOSE }));
console.log(`${frames.length} moments`);
