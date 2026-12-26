/**
 * Plays the whole assembly once with the wires simulated and stores how they lie
 * at the end of every step, so that the page can open at any step at once.
 *
 *     node scripts/assembly_rest.mts          after a change to build.ts, rope.ts or the wires
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { makeBuild, type Build, type WireFile } from '../src/assembly/build.ts';
import { Cables } from '../src/assembly/cables.ts';

const folder = new URL('../public/assembly/', import.meta.url);

/** The shapes at the end of each step. `each` sees every moment on the way. */
export function playThrough(each?: (t: number, build: Build, cables: Cables) => void): { rest: Record<string, Record<string, number[]>>; build: Build } {
  const file = JSON.parse(readFileSync(new URL('wires.json', folder), 'utf8')) as WireFile;
  const build = makeBuild(file, 'drv8825'), cables = new Cables(build, file), dt = 1 / 100;
  const rest: Record<string, Record<string, number[]>> = {};
  cables.reset(0);
  let t = 0;
  for (const s of build.time.spans) {
    for (; t < s.t1; t += dt) {
      cables.step(t, dt);
      each?.(t, build, cables);
    }
    t = s.t1;
    let n = 0;
    do cables.step(t, dt); while (++n < 150 || (n < 500 && cables.speed > 2));
    rest[s.id] = cables.store();
  }
  return { rest, build };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { rest, build } = playThrough();
  writeFileSync(new URL('rest.json', folder), JSON.stringify(rest));
  console.log(`rest.json: ${Object.keys(rest).length} steps, ${build.time.clock.toFixed(0)} s`);
}
