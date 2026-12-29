/**
 * What the rig is made of: the holes of the board, the wires and their heat
 * shrink, and the nets that solder joins. `story.ts` says in which order they go
 * together.
 */
import rig from './rig.json' with { type: 'json' };
import type { Timeline, P3 } from './timeline.ts';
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
  /** The shape each rope lies in on the mat at first, world millimetres. */
  bench: Map<string, Float64Array>;
}

const [X0, Y0, TOP, PITCH] = rig.board;
/** A hole of the board, on its printed side, in the finished rig. */
export const hole = (a: string, up = 0): P3 => [X0 - PITCH * (Number(a.slice(1)) - 1), Y0 - PITCH * (a.charCodeAt(0) - 65), TOP + up];

export const LOOSE = ['power-in', 'power-switched', 'gnd-board', 'gnd-loop-1', 'gnd-loop-2', 'encoder', 'motor-a', 'motor-b'] as const;
/** How many points at an end of a rope go with what it is fixed to, where that is more than two: they are bent to shape beforehand. */
export const STIFF: Record<string, number> = { 'encoder.a': 9, 'encoder.b': 10, 'power-in.b': 3, 'power-switched.b': 3 };
export const FEET = ['foot-1', 'foot-2', 'foot-3', 'foot-4'];

/** Mean of the wires that run together, as `n` points at equal distances. */
export function centreline(wires: { at: number[] }[], n: number): Float64Array {
  const m = wires[0].at.length / 3, c = new Float64Array(3 * m);
  for (const w of wires) for (let i = 0; i < 3 * m; i++) c[i] += w.at[i] / 100 / wires.length;
  return even(c, n);
}
/** The wires of a cable with their points side by side along its middle line, evenly spaced on that. */
export function abreast(wires: { at: number[] }[]): Float64Array[] {
  const m = wires[0].at.length / 3, run = [0], mid = (i: number, k: number) => wires.reduce((q, w) => q + w.at[3 * i + k], 0) / wires.length;
  for (let i = 1; i < m; i++) run.push(run[i - 1] + Math.hypot(mid(i, 0) - mid(i - 1, 0), mid(i, 1) - mid(i - 1, 1), mid(i, 2) - mid(i - 1, 2)));
  const out = wires.map(() => new Float64Array(3 * m));
  let k = 1;
  for (let j = 0; j < m; j++) {
    const s = (run[m - 1] * j) / (m - 1);
    while (k < m - 1 && run[k] < s) k++;
    const f = (s - run[k - 1]) / (run[k] - run[k - 1] || 1);
    wires.forEach((w, i) => { for (let c = 0; c < 3; c++) out[i][3 * j + c] = (w.at[3 * (k - 1) + c] * (1 - f) + w.at[3 * k + c] * f) / 100; });
  }
  return out;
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
/** Points along a rope: about one every 3 mm. */
export const NODES: Record<string, number> = { 'power-in': 34, 'power-switched': 34, 'gnd-board': 12, 'gnd-loop-1': 27, 'gnd-loop-2': 27, encoder: 90, 'motor-a': 34, 'motor-b': 28 };

export const SLEEVES: Sleeve[] = [
  { id: 'shrink-minus', ropes: ['gnd-board', 'gnd-loop-1', 'gnd-loop-2'], cover: 'shrink_black', length: 8.6, stops: [[0, 1.15], [1.2, 1.3], [2.5, 1.47], [7.8, 1.47], [8.6, 1.42]], loose: 1.85, away: 3 },
  { id: 'shrink-plus', ropes: ['power-in'], cover: 'shrink_red', length: 15.5, stops: [[0, 1.2], [3, 1.45], [4.5, 1.72], [14.5, 1.72], [15.5, 1.62]], loose: 2, away: 5.5 },
];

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
export const linked = (driver: Driver, a: string, b: string) => ([...rig.bridges.both, ...rig.bridges[driver]] as string[][]).some(([p, q]) => (p === a && q === b) || (p === b && q === a));
