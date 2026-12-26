/**
 * The assembly guide's words against its model: every name in the steps and the
 * parts list has to exist, and every link has to lead somewhere. No browser.
 *
 *   node tests/assembly_steps.test.mts
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import GithubSlugger from 'github-slugger';
import type { WireFile } from '../src/assembly/build.ts';
import { Cables } from '../src/assembly/cables.ts';
import { PARTS } from '../src/assembly/parts.ts';
import { DRIVERS, STEPS } from '../src/assembly/steps.ts';
import { makeStory } from '../src/assembly/story.ts';
import { textFor, type Text } from '../src/assembly/types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'public/assembly');
const DOCS = path.join(ROOT, 'src/content/docs');

let failures = 0;
function check(name: string, problems: string[]) {
  if (!problems.length) return console.log(`  ok   ${name}`);
  failures += 1;
  console.log(`  FAIL ${name}\n       ${[...new Set(problems)].join('\n       ')}`);
}

const glb = await fs.readFile(path.join(ASSETS, 'rig.glb'));
const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
const nodes: string[] = json.nodes.map((n: { name: string }) => n.name);
const nodeSet = new Set(nodes);

const wires = JSON.parse(await fs.readFile(path.join(ASSETS, 'wires.json'), 'utf8')) as WireFile;
const build = makeStory(wires, 'drv8825');
// Wires, heat shrink and solder are drawn by the viewer; the rest is in the model file.
const drawn = [...Object.keys(wires.board), ...new Cables(build, wires).strands.map((s) => s.id), 'solder-side'];
for (const name of drawn) nodeSet.add(name);

/** Model nodes a name in the steps stands for. */
const nodesFor = (name: string) => (name === 'driver' ? DRIVERS.map((d) => `driver-${d.id}`) : [name]);
const missing = (where: string, names: readonly string[]) =>
  names.flatMap(nodesFor).filter((n) => !nodeSet.has(n)).map((n) => `${where}: ${n}`);

check('step ids are unique', STEPS.map((s) => s.id).filter((id, i, all) => all.indexOf(id) !== i));

const pieces: string[] = [];
const rows = STEPS.flatMap((s) =>
  DRIVERS.flatMap((d) => (s.wires?.(d.id) ?? []).map((row) => ({ step: s.id, row })))
);
for (const step of STEPS) pieces.push(...missing(`${step.id} labels`, (step.labels ?? []).flatMap((l) => (l.on ? [l.on] : []))));
for (const { step, row } of rows) pieces.push(...missing(`${step} wires`, row.parts));
for (const [key, part] of Object.entries(PARTS)) pieces.push(...missing(`PARTS.${key}`, part.pieces));
check('every piece named in steps and parts is in the model', pieces);

// Every step of the words has its moves, for either driver.
const order: string[] = [];
for (const { id } of DRIVERS) {
  const spans = makeStory(wires, id).time.spans.map((s) => s.id);
  if (spans.join() !== STEPS.map((s) => s.id).join()) order.push(`${id}: ${spans.join(' ')}`);
}
check('the words and the moves have the same steps in the same order', order);
const BEFORE: [string, string, string][] = [
  ['leads', 'modules', 'the Nano covers the holes of the encoder cable and the ground leads'],
  ['underside', 'board-in', 'the underside cannot be reached in the box'],
  ['board-in', 'jack', 'the board goes in before anything is on the back panel'],
  ['jack', 'power', 'there is nothing to solder to or push the spades onto yet'],
  ['power', 'current', 'the current is set with the power on'],
  ['current', 'motor-cable', 'the current is set before the motor is connected'],
  ['motor-cable', 'motor-in', 'the motor covers the board'],
  ['motor-in', 'lid', 'the lid closes over the motor'],
  ['lid', 'sensor', 'the cable comes up through the lid before the encoder is on it'],
  ['sensor', 'arm-on', 'the cable is pressed into the arm before the arm goes on'],
  ['sensor', 'pendulum', 'the pendulum hangs in the bearing'],
];
const place = (id: string) => STEPS.findIndex((s) => s.id === id);
check('the order can be done by hand', BEFORE.filter(([a, b]) => place(a) < 0 || place(a) >= place(b)).map(([a, b, why]) => `${a} has to come before ${b}: ${why}`));

// Within one step, or where the step says nothing about it, the moves have to get the order right.
const ARRIVES: [string, string, string][] = [
  ['encoder.a', 'nano', 'the Nano covers the holes of the encoder cable'],
  ['gnd-board.b', 'nano', 'the Nano covers the holes of the ground leads'],
  ['gnd-loop-1.b', 'nano', 'the Nano covers the holes of the ground leads'],
  ['gnd-loop-2.b', 'nano', 'the Nano covers the holes of the ground leads'],
  ['jack', 'jack-nut', 'the nut screws onto the jack'],
  ['bearing', 'encoder.b', 'the bearing goes into the arm before the encoder does'],
  ['magnet', 'pendulum', 'the magnet cannot be reached once the pendulum hangs'],
];
const early: string[] = [];
for (const { id } of DRIVERS) {
  const T = makeStory(wires, id).time;
  // when it last got anywhere by being moved
  const there = (part: string) => T.legs.get(part)?.filter((l) => l.t1 > l.t0).pop()?.t1 ?? NaN;
  for (const [a, b, why] of ARRIVES) if (!(there(a) <= there(b))) early.push(`${id}: ${a} (${there(a).toFixed(1)} s) has to be there before ${b} (${there(b).toFixed(1)} s): ${why}`);
}
check('and so can the moves within the steps', early);

const owners = [...nodeSet].map((node) => ({
  node,
  parts: Object.keys(PARTS).filter((key) => PARTS[key].pieces.includes(node)),
}));
check(
  'every model node belongs to exactly one part',
  owners.filter((o) => o.parts.length !== 1).map((o) => `${o.node}: ${o.parts.join(', ') || 'none'}`)
);

check(
  'every needed part exists',
  STEPS.flatMap((s) => s.needs.flatMap((n) => n.split('|')).filter((k) => !PARTS[k]).map((k) => `${s.id}: ${k}`))
);

const holes = rows.flatMap(({ step, row }) =>
  [row.from, row.to, ...(row.runs?.flat() ?? [])].filter((end) => /^[A-Za-z]\d+$/.test(end)).map((end) => ({ step, end }))
);
check('wiring rows name holes', holes.length ? [] : ['none found']);
check(
  'every wiring hole exists',
  holes
    .filter(({ end }) => !(/^[A-N]\d+$/.test(end) && +end.slice(1) >= 1 && +end.slice(1) <= 20))
    .map(({ step, end }) => `${step}: ${end}`)
);

/*
 * The wiring rows, followed the way a builder solders them, against the pins the
 * firmware drives and the driver tables in electronics.md. The pin positions are
 * written out here on purpose: taken from the model, a mistake there would pass.
 */
const firmware = await fs.readFile(path.join(ROOT, '../firmware/RLControl/RLControl.ino'), 'utf8');
const constant = (name: string) => Number(firmware.match(new RegExp(`\\b${name}\\s*=\\s*(\\d+)`))?.[1]);
const row = (letters: string, n: number) => [...letters].map((l) => `${l}${n}`);
const NANO: Record<string, string> = Object.fromEntries([
  ...row('ABCDEFGH', 14).map((h, i) => [`D${9 - i}`, h]),
  ...row('EFGHIJKL', 20).map((h, i) => [['A4', 'A5', 'A6', 'A7', '5V', 'RST', 'GND', 'VIN'][i], h]),
]);
const DRIVER_LOGIC = {
  drv8825: ['EN', 'M0', 'M1', 'M2', 'RESET', 'SLEEP', 'STEP', 'DIR'],
  tmc2209: ['EN', 'MS1', 'MS2', 'UART_TX', 'UART_RX', 'CLK', 'STEP', 'DIR'],
};
// The switch is on, so both its contacts are the supply.
const TERMINAL: Record<string, string> = { Jack: 'supply -', 'Jack centre': 'supply +', Switch: 'supply +' };
const ENCODER = { VCC: 1, GND: 1, SCL: 1, SDA: 1 };
const wiring: string[] = [];
for (const { id } of DRIVERS) {
  const net = new Map<string, string>();
  const find = (h: string): string => (net.has(h) ? find(net.get(h)!) : h);
  const join = (a: string, b: string) => find(a) !== find(b) && net.set(find(a), find(b));
  for (const step of STEPS) {
    for (const r of step.wires?.(id) ?? []) {
      for (const run of r.runs ?? []) for (const h of run) join(run[0], h);
      if (r.runs) continue;
      const at = (end: string) => TERMINAL[end] ?? (end in ENCODER ? `encoder ${end}` : end);
      join(at(r.from), at(r.to));
    }
  }
  const logic = Object.fromEntries(DRIVER_LOGIC[id].map((p, i) => [p, row('EFGHIJKL', 9)[i]]));
  const nets: Record<string, string[]> = {
    '+12 V': ['supply +', NANO.VIN, 'E4', 'A5', 'A4'],
    GND: ['supply -', NANO.GND, 'F4', 'L4', 'C5', 'C4', 'encoder GND'],
    '5 V': [NANO['5V'], 'K4', 'encoder VCC', ...(id === 'drv8825' ? [logic.M0, logic.M1, logic.M2] : [logic.MS1])],
    STEP: [NANO[`D${constant('STEP_PIN')}`], logic.STEP],
    DIR: [NANO[`D${constant('DIR_PIN')}`], logic.DIR],
    ENABLE: [NANO[`D${constant('ENABLE_PIN')}`], logic.EN],
    SDA: [NANO.A4, 'encoder SDA'],
    SCL: [NANO.A5, 'encoder SCL'],
    ...Object.fromEntries('GHIJ'.split('').map((c) => [`motor ${c}`, [`${c}3`, `${c}4`]])),
    ...(id === 'drv8825'
      ? { 'RESET to SLEEP': [logic.RESET, logic.SLEEP] }
      : { MS2: [logic.MS2], UART_TX: [logic.UART_TX], UART_RX: [logic.UART_RX], CLK: [logic.CLK] }),
  };
  const seen = new Map<string, string>();
  for (const [name, ends] of Object.entries(nets)) {
    const roots = new Set(ends.map((e) => find(e ?? 'nowhere')));
    if (roots.size > 1) wiring.push(`${id}: ${name} is broken: ${ends.map((e) => `${e} (${find(e)})`).join(', ')}`);
    for (const r of roots) {
      if (seen.has(r)) wiring.push(`${id}: ${name} touches ${seen.get(r)}`);
      seen.set(r, name);
    }
  }
}
check('the wiring rows connect the right pins, and nothing else, on both drivers', wiring);
check('the step size in the text is the one in the firmware', DRIVERS.flatMap(({ id }) => {
  const said = textFor(STEPS.find((s) => s.id === 'underside')!.does, id).match(/1\/(\d+) steps/)?.[1];
  return Number(said) === constant('MICROSTEPS') ? [] : [`${id}: MICROSTEPS is ${constant('MICROSTEPS')}, the step "underside" says 1/${said}`];
}));

const texts: { where: string; text: string }[] = [];
const add = (where: string, text: Text | undefined) => {
  if (text !== undefined) for (const d of DRIVERS) texts.push({ where, text: textFor(text, d.id) });
};
for (const s of STEPS) {
  for (const t of [s.title, s.next, s.does, s.check, s.avoid]) add(s.id, t);
  for (const label of s.labels ?? []) add(s.id, label.text);
}
for (const { step, row } of rows) for (const t of [row.name, row.from, row.to]) add(step, t);
check('no step text has an em dash', texts.filter((t) => t.text.includes('\u2014')).map((t) => t.where));
for (const [key, part] of Object.entries(PARTS)) add(`PARTS.${key}`, part.spec);

async function headings(page: string): Promise<Set<string> | null> {
  for (const file of [`${page}.md`, `${page}.mdx`, `${page}/index.md`, `${page}/index.mdx`]) {
    const source = await fs.readFile(path.join(DOCS, file), 'utf8').catch(() => null);
    if (source === null) continue;
    const slugger = new GithubSlugger();
    const prose = source.replace(/^(```|~~~)[\s\S]*?^\1/gm, '');
    return new Set(
      [...prose.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) =>
        slugger.slug(m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, ''))
      )
    );
  }
  return null;
}

const links: string[] = [];
let linked = 0;
for (const { where, text } of texts) {
  for (const [, url] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!url.startsWith('/')) continue;
    linked += 1;
    const [page, hash] = url.split('#');
    const found = await headings(page.replace(/^\/|\/$/g, ''));
    if (!found) links.push(`${where}: no page ${page}`);
    else if (hash && !found.has(hash)) links.push(`${where}: no heading #${hash} on ${page}`);
  }
}
check(`every internal link resolves (${linked} checked)`, links);

let bytes = 0;
for (const file of await fs.readdir(ASSETS, { recursive: true, withFileTypes: true })) {
  if (file.isFile()) bytes += (await fs.stat(path.join(file.parentPath, file.name))).size;
}
check(
  `the model and textures are under 8 MB (${(bytes / 1e6).toFixed(1)} MB)`,
  bytes < 8e6 ? [] : [`${bytes} bytes`]
);

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
