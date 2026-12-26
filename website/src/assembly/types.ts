/** What a step is. `steps.ts` holds the words, `build.ts` the moves. */

export type Driver = 'drv8825' | 'tmc2209';
export type Vec3 = readonly [number, number, number];

/** Text with `code` and [links](/build/bom/). A pair where the two drivers differ. */
export type Text = string | Record<Driver, string>;
export const textFor = (t: Text, driver: Driver): string => (typeof t === 'string' ? t : t[driver]);

export type Chapter = 'Start' | 'Board' | 'Box and power' | 'Motor' | 'Arm and encoder' | 'Pendulum' | 'Checks';

export interface Label {
  text: Text;
  /** Point in the finished rig, mm. */
  at: Vec3;
  /** The part it belongs to, whose place it follows. Default: the box. */
  on?: string;
}

/** Rows shown as a wiring list. `parts` light up in the model when a row is chosen. */
export interface WireRow {
  parts: readonly string[];
  colour: string;
  name: string;
  from: string;
  to: string;
  /** Solder runs instead of a wire: each run is a chain of neighbouring holes. */
  runs?: readonly (readonly string[])[];
  /** The end lies under a module in every photo, so the hole is worked out, not read. */
  hidden?: boolean;
}

export interface Step {
  /** Also the link: #step-<id> */
  id: string;
  chapter: Chapter;
  title: string;
  /** Finishes the sentence "Next: ..." */
  next: string;
  /** Part keys from parts.ts, picked up in this step. */
  needs: readonly string[];
  does: Text;
  check?: Text;
  avoid?: Text;
  wires?: (driver: Driver) => WireRow[];
  labels?: readonly Label[];
  /** The finished machine moves at the end of the step. */
  play?: 'sweep' | 'balance';
}
