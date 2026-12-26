/** What a step is. `steps.ts` holds the words and the moves, `scene.ts` plays them. */

export type Driver = 'drv8825' | 'tmc2209';
export type Vec3 = readonly [number, number, number];

/** Text with `code` and [links](/build/bom/). A pair where the two drivers differ. */
export type Text = string | Record<Driver, string>;
export const textFor = (t: Text, driver: Driver): string => (typeof t === 'string' ? t : t[driver]);

export type Chapter = 'Start' | 'Board' | 'Box and power' | 'Motor' | 'Arm and encoder' | 'Pendulum' | 'Checks';

/** Things that move as one. */
export type Unit = 'board' | 'motor' | 'lid' | 'arm' | 'pendulum';

/** Where the encoder cable lies. */
export type Loom = 'none' | 'bench' | 'out' | 'lid' | 'home';

/** Parts coming in during a step, in order. Distances are millimetres. */
export interface Arrive {
  parts: readonly string[];
  /** Offset it starts from. */
  from?: Vec3;
  /** Wires: draw it along its length instead of moving it in. */
  draw?: boolean;
  /** Start together with the previous entry. */
  together?: boolean;
}

export interface View {
  /** Degrees. 0 looks at the front, 90 at the switch side, 180 at the back panel. */
  yaw: number;
  /** Degrees above the bench. Negative looks from below. */
  pitch: number;
  /** Point to look at and the radius to fit around it, mm. */
  at: Vec3;
  size: number;
}

export interface Shot {
  /** Everything on the stage once the step is done. */
  on: readonly string[];
  arrive?: readonly Arrive[];
  loom?: Loom;
  /** Where a unit hovers when the step begins, and when it ends. Zero is its final place. */
  lift?: Partial<Record<Unit, { from?: Vec3; to?: Vec3 }>>;
  /** Height of the bench top, mm. */
  bench: number;
  view: View;
  /** Slice these parts open, keeping what lies behind the plane: axis and position, mm. */
  cut?: { parts: readonly string[]; axis: 'x' | 'y'; at: number; keep: 1 | -1 };
  /** Move by hand at the end of the step. */
  play?: 'sweep' | 'balance';
}

export interface Label {
  text: Text;
  /** World point in mm, with every unit in its final place. */
  at: Vec3;
  /** The unit it rides on, if that unit is lifted. */
  unit?: Unit;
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
  shot: Shot;
}
