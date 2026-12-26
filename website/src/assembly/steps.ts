/**
 * The build, in the order it is done.
 *
 * Every number a reader acts on comes from the meshes, the photos, the parts
 * list or electronics.md; the wiring rows come from rig.json, which the model
 * is built from, so the words and the picture cannot disagree.
 */
import rig from './rig.json' with { type: 'json' };
import type { Chapter, Driver, Step, Vec3, WireRow } from './types.ts';

export const CHAPTERS: readonly Chapter[] = ['Start', 'Board', 'Box and power', 'Motor', 'Arm and encoder', 'Pendulum', 'Checks'];

/** A protoboard hole at the board's top face, mm. */
export const hole = (addr: string, up = 0): Vec3 => {
  const [bx, by, top, pitch] = rig.board;
  return [bx - pitch * (Number(addr.slice(1)) - 1), by - pitch * (addr.charCodeAt(0) - 65), top + up];
};

const wire = (id: string): WireRow => {
  const w = rig.wires.find((x) => x.id === id);
  if (!w) throw new Error(`steps: no wire ${id}`);
  return { parts: [id], colour: w.colour, name: w.net, from: w.from, to: w.to, hidden: !w.seen };
};
const enc = rig.encoder as Record<string, { hole: string; colour: string }>;

/** The runs of solder that join neighbouring holes, one row per net. */
function bridges(driver: Driver): WireRow[] {
  const runs: string[][] = [];
  for (const [a, b] of [...rig.bridges.both, ...rig.bridges[driver]] as string[][]) {
    const [x, y] = [a, b].map((h) => runs.find((r) => r.includes(h)));
    if (x && y) x.push(...runs.splice(runs.indexOf(y), 1)[0]);
    else if (x) x.push(b);
    else if (y) y.push(a);
    else runs.push([a, b]);
  }
  const by = (h: string) => h.charCodeAt(0) * 100 + Number(h.slice(1));
  for (const r of runs) r.sort((p, q) => by(p) - by(q));
  const holes: Record<string, { name: string; colour: string }> = {};
  for (const w of rig.wires) holes[w.from] = holes[w.to] = { name: w.net, colour: w.net === 'GND' ? 'black' : w.colour };
  for (const h of rig.jack.GND) holes[h] = { name: 'GND', colour: 'black' };
  for (const [n, e] of Object.entries(enc)) holes[e.hole] ??= { name: n, colour: e.colour };
  for (const h of Object.keys(rig.motor)) holes[h] = { name: 'Motor', colour: 'silver' };
  const rows = new Map<string, { colour: string; runs: string[][] }>();
  for (const r of runs) {
    const net = r.map((h) => holes[h]).find(Boolean) ?? { name: 'RESET to SLEEP', colour: 'silver' };
    if (!rows.has(net.name)) rows.set(net.name, { colour: net.colour, runs: [] });
    rows.get(net.name)!.runs.push(r);
  }
  return [...rows].map(([name, { colour, runs }]) => ({ parts: ['solder-side'], colour, name, from: '', to: '', runs }));
}

const SOCKETS = ['nano-socket-a', 'nano-socket-d', 'driver-socket-motor', 'driver-socket-logic', 'header-coil'];
const POWER_WIRES = ['vmot', 'gnd-link', 'vin', 'gnd-nano', 'v5-driver', 'v5-mode'];
const SIGNAL_WIRES = ['step', 'enable', 'dir'];
const FEET = ['foot-1', 'foot-2', 'foot-3', 'foot-4'];
const JACK_LEADS = ['power-in', 'shrink-plus', 'shrink-minus', 'gnd-board', 'gnd-loop-1', 'gnd-loop-2'];
const SPADES = ['spade-in', 'sleeve-in', 'spade-switched', 'sleeve-switched'];
const CABLE = ['motor-plug', 'coil-plug', 'coil-red', 'coil-blue', 'coil-green', 'coil-black', 'coil-tie'];

// `driver` and `solder-side` stand for whichever board the reader picked.
const BARE = ['protoboard', ...SOCKETS, 'cap-electrolytic', 'cap-ceramic'];
const WIRED = [...BARE, ...POWER_WIRES, ...SIGNAL_WIRES, 'solder-side'];
const BOARD = [...WIRED, 'nano', 'driver'];
const PANEL = ['base', ...FEET, 'jack', 'jack-nut', 'switch', ...JACK_LEADS, ...SPADES, 'power-switched'];
const BOX = [...PANEL, ...BOARD];
const UNIT = ['bracket', 'motor', 'motor-shaft', 'motor-heatsink'];
const LIDDED = [...BOX, ...UNIT, ...CABLE, 'lid'];
const ARM = ['arm', 'bearing', 'as5600', 'encoder-socket-power', 'encoder-socket-i2c'];
const PENDULUM = ['pendulum', 'coin', 'magnet'];
const ALL = [...LIDDED, ...ARM, ...PENDULUM];

const BENCH_BOARD = 5.6;

export const STEPS: readonly Step[] = [
  {
    id: 'overview',
    chapter: 'Start',
    title: 'What you are building',
    next: 'fit the sockets',
    needs: [],
    does: 'A motor in a box turns an arm, and a pendulum swings freely from the end of it. You build four units on the bench (board, motor, arm, pendulum), then stack them. There is also a [video of the build](https://www.youtube.com/watch?v=rKChjuuR7K8). Drag to look around, and tap any part to see what it is.',
    check: 'You have every part on the [parts list](/build/bom/), and the pendulum was [printed with its coin inside](/build/printing/).',
    shot: { on: ALL, loom: 'home', bench: -2, view: { yaw: 38, pitch: 20, at: [0, -14, 48], size: 86 } },
  },
  {
    id: 'sockets',
    chapter: 'Board',
    title: 'Solder the sockets and the motor header',
    next: 'add the capacitors',
    needs: ['protoboard', 'sockets', 'coil-header'],
    does: 'Lay the board with its printed letters up and column A away from you. The Nano’s two eight-way sockets go in A14 to H14 and E20 to L20. The driver’s go in E4 to L4 and E9 to L9, and the four-pin header in G3 to J3.',
    check: 'Every strip stands straight. Plug the Nano and the driver in while you solder and they line up by themselves.',
    avoid: 'Solder one pin of each strip first. A crooked strip is easy to fix now and very hard later.',
    labels: [
      { text: 'Nano, rows 14 and 20', at: hole('E20', 8.5) },
      { text: 'Driver, rows 4 and 9', at: hole('E9', 8.5) },
      { text: 'Motor header, G3 to J3', at: hole('I3', 8) },
    ],
    shot: {
      on: ['protoboard', ...SOCKETS],
      arrive: [
        { parts: ['protoboard'], from: [0, 0, 30] },
        { parts: ['nano-socket-a'], from: [0, 0, 34] },
        { parts: ['nano-socket-d'], from: [0, 0, 34] },
        { parts: ['driver-socket-logic'], from: [0, 0, 34] },
        { parts: ['driver-socket-motor'], from: [0, 0, 34] },
        { parts: ['header-coil'], from: [0, 0, 34] },
      ],
      bench: BENCH_BOARD,
      view: { yaw: 28, pitch: 42, at: [-8, 13, 14], size: 38 },
    },
  },
  {
    id: 'capacitors',
    chapter: 'Board',
    title: 'Add the two capacitors',
    next: 'solder the power wires',
    needs: ['cap-big', 'cap-small'],
    does: 'Both sit across the 12 V supply, right beside the driver. The black can goes between A5 and C5 with its striped side at C5. The yellow one goes between A4 and C4, either way round.',
    check: 'The pale stripe on the can faces C5, the ground side.',
    avoid: 'An electrolytic capacitor fitted backwards can burst when you switch on.',
    labels: [
      { text: '22 µF, stripe at C5', at: hole('B5', 8) },
      { text: '100 nF', at: hole('B4', 6) },
    ],
    shot: {
      on: BARE,
      arrive: [
        { parts: ['cap-electrolytic'], from: [0, 0, 26] },
        { parts: ['cap-ceramic'], from: [0, 0, 26] },
      ],
      bench: BENCH_BOARD,
      view: { yaw: 52, pitch: 38, at: [3, 22, 15], size: 22 },
    },
  },
  {
    id: 'power-wires',
    chapter: 'Board',
    title: 'Solder the power wires',
    next: 'solder the signal wires',
    needs: ['hookup'],
    does: 'Six short wires carry 12 V, 5 V and ground between the driver and the Nano. Choose a row to light it up on the board.',
    check: 'Each wire sits in the two holes of its row. They only become circuits once you join the holes underneath, two steps from here.',
    avoid: 'Cut each wire a little long. One that is 2 mm short turns the next joint into a fight.',
    wires: () => POWER_WIRES.map(wire),
    shot: {
      on: [...BARE, ...POWER_WIRES],
      arrive: POWER_WIRES.map((id) => ({ parts: [id], draw: true })),
      bench: BENCH_BOARD,
      view: { yaw: 24, pitch: 58, at: [-8, 11, 12], size: 36 },
    },
  },
  {
    id: 'signal-wires',
    chapter: 'Board',
    title: 'Solder the three signal wires',
    next: 'attach the encoder cable',
    needs: ['hookup'],
    does: 'These carry step, direction and enable from the Nano to the driver.',
    check: 'Each wire runs from the Nano’s inner socket to the driver’s inner socket.',
    wires: () => SIGNAL_WIRES.map(wire),
    shot: {
      on: [...BARE, ...POWER_WIRES, ...SIGNAL_WIRES],
      arrive: SIGNAL_WIRES.map((id) => ({ parts: [id], draw: true })),
      bench: BENCH_BOARD,
      view: { yaw: 12, pitch: 62, at: [-10, 14, 12], size: 28 },
    },
  },
  {
    id: 'encoder-cable',
    chapter: 'Board',
    title: 'Attach the encoder cable',
    next: 'join the underside',
    needs: ['loom'],
    does: 'Twist four thin wires together, about 25 cm long, and solder one end between the Nano’s sockets. Leave the other end bare: it has to pass through the lid and the arm before it meets the encoder.',
    check: 'Note which colour goes to which hole. You need the same order at the other end.',
    avoid: 'Do this before the Nano goes in, because it covers these holes.',
    wires: () =>
      ['VCC', 'GND', 'SCL', 'SDA'].map((n) => ({
        parts: [`loom-${n.toLowerCase()}`],
        colour: enc[n].colour,
        name: n === 'VCC' ? '5 V' : n,
        from: enc[n].hole,
        to: n,
      })),
    shot: {
      on: [...BARE, ...POWER_WIRES, ...SIGNAL_WIRES],
      loom: 'bench',
      bench: BENCH_BOARD,
      view: { yaw: -18, pitch: 46, at: [-34, 8, 10], size: 56 },
    },
  },
  {
    id: 'underside',
    chapter: 'Board',
    title: 'Join the holes underneath',
    next: 'push in the Nano',
    needs: ['solder'],
    does: {
      drv8825: 'Turn the board over and run solder from hole to hole, one row of this list at a time. For the DRV8825 the 5 V run also takes in M0, M1 and M2, which sets 1/32 steps, and RESET is joined to SLEEP.',
      tmc2209: 'Turn the board over and run solder from hole to hole, one row of this list at a time. For the TMC2209, 5 V goes to MS1 only and MS2 stays unconnected, which sets 1/32 steps.',
    },
    check: 'Now use a multimeter, with no module plugged in: 12 V (A5), 5 V (K3) and ground (C5 and L3) must not be connected to each other.',
    avoid: {
      drv8825: 'These joins are only right for a DRV8825. Remove the RESET to SLEEP join before you ever fit a TMC2209.',
      tmc2209: 'Do not join RESET to SLEEP. On this board those pins do something else, and the motor never fully lets go. See [wiring differences](/build/electronics/#wiring--not-a-like-for-like-pin-swap).',
    },
    wires: bridges,
    shot: {
      on: WIRED,
      loom: 'bench',
      arrive: [{ parts: ['solder-side'], from: [0, 0, -14] }],
      bench: BENCH_BOARD,
      view: { yaw: 14, pitch: -52, at: [-8, 13, 9], size: 38 },
    },
  },
  {
    id: 'nano',
    chapter: 'Board',
    title: 'Push in the Nano',
    next: 'push in the driver',
    needs: ['nano'],
    does: 'Solder pins to the Nano only from D2 to D9 and from A4 to VIN: the sockets take no others, and pins beside the USB socket would hit the board. The USB socket points away from column N and hangs over the edge, because it has to reach the back panel.',
    check: 'The pin marked VIN sits at L20, and D2 sits at H14. Press on both long edges, not on the chip.',
    labels: [{ text: 'USB over the edge', at: [-25, 42, 25] }],
    shot: {
      on: [...WIRED, 'nano'],
      loom: 'bench',
      arrive: [{ parts: ['nano'], from: [0, 0, 36] }],
      bench: BENCH_BOARD,
      view: { yaw: -28, pitch: 38, at: [-14, 16, 17], size: 42 },
    },
  },
  {
    id: 'driver',
    chapter: 'Board',
    title: 'Push in the motor driver',
    next: 'fit the feet',
    needs: ['drv8825|tmc2209'],
    does: 'Point the end with the small round trimmer at the capacitors. Start all 16 pins, then press evenly on the board’s edges.',
    check: {
      drv8825: 'The corner pin marked VMOT sits at E4, on the short red wire.',
      tmc2209: 'The corner pin marked VM sits at E4, on the short red wire. No photo of the real rig shows this board, so check yours against its own markings.',
    },
    avoid: 'Fitted backwards, the driver can be destroyed the moment you switch on.',
    labels: [
      { text: 'Trimmer end', at: [-1.35, 18.05, 25.5] },
      { text: 'Capacitors', at: hole('B5', 8) },
    ],
    shot: {
      on: BOARD,
      loom: 'bench',
      arrive: [{ parts: ['driver'], from: [0, 0, 32] }],
      bench: BENCH_BOARD,
      view: { yaw: 48, pitch: 36, at: [-3, 14, 18], size: 32 },
    },
  },
  {
    id: 'feet',
    chapter: 'Box and power',
    title: 'Stick feet under the box',
    next: 'fit the power jack',
    needs: ['base', 'feet'],
    does: 'Set the board aside and take the empty box. Press a rubber foot into each of the four shallow recesses underneath.',
    check: 'The box stands still when you nudge it. Without feet it can walk across the table while the pendulum swings up.',
    shot: {
      on: ['base', ...FEET],
      arrive: [{ parts: ['base'], from: [0, 0, 24] }, { parts: FEET, from: [0, 0, -22] }],
      bench: -2,
      view: { yaw: 32, pitch: -34, at: [0, 0, 26], size: 66 },
    },
  },
  {
    id: 'jack',
    chapter: 'Box and power',
    title: 'Fit the power jack',
    next: 'clip in the switch',
    needs: ['jack', 'leads'],
    does: 'Solder the leads to the jack on the bench and shrink a sleeve over each joint. Feed them through the small round hole from outside, slide the nut along the leads and tighten it.',
    check: 'The jack does not turn when you push a plug in.',
    avoid: 'Put the nut on before you solder anything to the far ends of the leads.',
    wires: () => [
      { parts: ['power-in', 'shrink-plus'], colour: 'red', name: '+12 V', from: 'Jack centre', to: 'Switch' },
      { parts: ['gnd-board', 'gnd-loop-1', 'gnd-loop-2', 'shrink-minus'], colour: 'black', name: 'GND', from: 'Jack sleeve', to: 'Board' },
    ],
    shot: {
      on: ['base', ...FEET, 'jack', 'jack-nut', ...JACK_LEADS],
      arrive: [
        { parts: ['jack'], from: [0, 46, 0] },
        { parts: ['jack-nut'], from: [0, -30, 0] },
        { parts: ['power-in', 'shrink-plus'], draw: true },
        { parts: ['shrink-minus', 'gnd-board', 'gnd-loop-1', 'gnd-loop-2'], draw: true },
      ],
      bench: -2,
      view: { yaw: 22, pitch: 48, at: [0, 14, 26], size: 56 },
    },
  },
  {
    id: 'switch',
    chapter: 'Box and power',
    title: 'Clip in the switch',
    next: 'connect the board',
    needs: ['switch', 'spades', 'leads'],
    does: 'Push the switch into the large hole from outside until it clicks. Crimp a spade onto the jack’s red lead and one onto a second thick lead, then slide both onto the switch.',
    check: 'Pull gently on each spade. The clear sleeves cover all the bare metal.',
    avoid: 'The second lead carries 12 V even though the one in the photographed rig is black. Use red if you have it, or mark it.',
    labels: [{ text: 'Black, but this is +12 V', at: [12.4, -14.4, 32.9] }],
    shot: {
      on: PANEL,
      arrive: [
        { parts: ['switch'], from: [0, 44, 0] },
        { parts: SPADES, from: [0, -14, 0] },
        { parts: ['power-switched'], draw: true },
      ],
      bench: -2,
      view: { yaw: -24, pitch: 48, at: [2, 14, 28], size: 56 },
    },
  },
  {
    id: 'leads',
    chapter: 'Box and power',
    title: 'Solder the leads to the board',
    next: 'lower the board in',
    needs: [],
    does: 'Hold the board above its place in the box, USB end towards the back panel. The lead from the switch goes into A6 and one thin black lead from the jack into C7, both from above. The other two thin leads go to K19 and K20 from below, because the Nano covers them.',
    check: 'Use the multimeter again, with nothing plugged in. A6 and C7 must not be connected. The jack’s centre pin connects to A6 only when the switch is on.',
    avoid: 'Leave every lead long enough to hold the board clear of the box while you solder.',
    wires: () => [
      { parts: ['power-switched'], colour: 'black', name: '+12 V', from: 'Switch', to: rig.jack['+12 V'][0] },
      ...rig.jack.GND.map((to, i) => ({ parts: [['gnd-board', 'gnd-loop-1', 'gnd-loop-2'][i]], colour: 'black', name: 'GND', from: 'Jack', to })),
    ],
    shot: {
      on: BOX,
      loom: 'out',
      lift: { board: { from: [0, -10, 96], to: [0, -10, 42] } },
      bench: -2,
      view: { yaw: 22, pitch: 50, at: [0, 8, 48], size: 60 },
    },
  },
  {
    id: 'board-in',
    chapter: 'Box and power',
    title: 'Lower the board into the box',
    next: 'set the motor current',
    needs: [],
    does: 'Tilt the USB end towards the back panel, then lower the board until its corners drop into the four brackets. Bring the encoder cable up beside the Nano and out of the box.',
    check: 'A USB-C cable plugs in from outside.',
    avoid: 'Lay the thick leads down beside the driver. The motor sits close above them.',
    labels: [
      { text: 'USB lines up with its slot', at: [-25.4, 41, 25] },
      { text: 'Corner bracket', at: [22.4, -4.5, 12] },
    ],
    shot: {
      on: BOX,
      loom: 'out',
      lift: { board: { from: [0, -10, 42] } },
      bench: -2,
      view: { yaw: 24, pitch: 61, at: [0, 4, 24], size: 58 },
    },
  },
  {
    id: 'current',
    chapter: 'Box and power',
    title: 'Set the motor current',
    next: 'press the motor into its bracket',
    needs: [],
    does: {
      drv8825: 'Do this now, before the motor is connected. Tape over each bare end of the encoder cable first, because the red one is live at 5 V. Plug in the 12 V supply and switch on. With the black probe on ground and the red one on the trimmer, turn it until you read 0.45 V. Then switch off.',
      tmc2209: 'Do this now, before the motor is connected. Tape over each bare end of the encoder cable first, because the red one is live at 5 V. Plug in the 12 V supply and switch on. With the black probe on ground and the red one on the trimmer, turn it until you read about 0.9 V. Then switch off.',
    },
    check: 'Later, after a few minutes of running, the motor feels warm but never too hot to touch.',
    avoid: {
      drv8825: 'Never plug or unplug the motor while the power is on. The TMC2209 needs a different voltage, so do not copy this number to one.',
      tmc2209: 'Many boards arrive set to 1.2 V or more, which burns the motor within minutes. Details are on the [electronics page](/build/electronics/#vref--current-tuning--the-tmc2209-sets-rms-not-peak).',
    },
    labels: [{ text: { drv8825: 'Trimmer, 0.45 V', tmc2209: 'Trimmer, 0.9 V' }, at: [-1.35, 18.05, 25.5] }],
    shot: {
      on: BOX,
      loom: 'out',
      bench: -2,
      view: { yaw: 14, pitch: 62, at: [2, 16, 24], size: 28 },
    },
  },
  {
    id: 'bracket',
    chapter: 'Motor',
    title: 'Press the motor into its bracket',
    next: 'stick on the heat sink',
    needs: ['motor', 'bracket'],
    does: 'Turn the motor so its white socket sits in the wide gap of the bracket. Push it down between the four corners until it rests on the thin webs.',
    check: 'The motor cannot turn or rock in the bracket. No screws are used.',
    labels: [{ text: 'White socket in the wide gap', at: [-24, 0, 51], unit: 'motor' }],
    shot: {
      on: ['bracket', 'motor', 'motor-shaft'],
      arrive: [
        { parts: ['bracket'], from: [0, 0, 20] },
        { parts: ['motor', 'motor-shaft'], from: [0, 0, 42] },
      ],
      bench: 34,
      view: { yaw: -52, pitch: 30, at: [0, 0, 62], size: 44 },
    },
  },
  {
    id: 'heatsink',
    chapter: 'Motor',
    title: 'Stick the heat sink underneath',
    next: 'plug in the motor cable',
    needs: ['motor-sink'],
    does: 'The opening under the bracket is a square turned by 45 degrees. Turn the heat sink to match, peel its film and press it onto the back of the motor.',
    check: 'It sits flat and touches the motor all over.',
    shot: {
      on: UNIT,
      arrive: [{ parts: ['motor-heatsink'], from: [0, 0, -34] }],
      bench: 20,
      view: { yaw: -34, pitch: -30, at: [0, 0, 46], size: 44 },
    },
  },
  {
    id: 'motor-cable',
    chapter: 'Motor',
    title: 'Plug in the motor cable',
    next: 'lower the motor in',
    needs: ['motor-cable'],
    does: 'The white plug goes into the motor and the black one onto the four-pin header beside the driver. Wind the spare length into a flat coil, tie it, and lay it along the front wall.',
    check: 'The switch is off. The coil lies flat and clear of the driver’s heat sink.',
    avoid: {
      drv8825: 'The photos do not show which way round the black plug sits. If the arm later turns the wrong way, switch off and turn this plug around.',
      tmc2209: 'The TMC2209 orders the coils differently. On the original rig, turning the black plug around from its DRV8825 position worked. The picture does not show that, so check your coils with a multimeter as the [electronics page](/build/electronics/#wiring--not-a-like-for-like-pin-swap) explains.',
    },
    labels: [
      { text: 'White plug', at: [-26.4, -5, 53], unit: 'motor' },
      { text: 'Black plug on G3 to J3', at: [9.8, 6, 25] },
      { text: 'Spare cable', at: [0.9, -33.6, 14] },
    ],
    shot: {
      on: [...BOX, ...UNIT, ...CABLE],
      loom: 'out',
      arrive: [
        { parts: ['motor-plug'], from: [-24, 0, 0] },
        { parts: ['coil-red', 'coil-blue', 'coil-green', 'coil-black'], draw: true },
        { parts: ['coil-tie'], from: [0, 0, 16] },
        { parts: ['coil-plug'], from: [0, 0, 16], together: true },
      ],
      lift: { motor: { from: [0, 0, 62], to: [0, 0, 62] } },
      cut: { parts: ['base', ...FEET], axis: 'y', at: -31, keep: 1 },
      bench: -2,
      view: { yaw: -12, pitch: 37, at: [0, 0, 62], size: 82 },
    },
  },
  {
    id: 'motor-in',
    chapter: 'Motor',
    title: 'Lower the motor into the box',
    next: 'thread the cable and close the lid',
    needs: [],
    does: 'Turn the unit so the white plug faces the wall beside the Nano. Lower it straight down until all four yellow arms rest on the ledges.',
    check: 'The motor’s metal face sits about 1 mm below the rim of the box.',
    avoid: 'Look underneath as it goes down. The bracket must not pinch the thick leads or the coiled cable.',
    labels: [
      { text: 'White plug beside the Nano', at: [-26, 0, 51], unit: 'motor' },
      { text: 'Arms land on the ledges', at: [40, 0, 45] },
    ],
    shot: {
      on: [...BOX, ...UNIT, ...CABLE],
      loom: 'out',
      lift: { motor: { from: [0, 0, 62] } },
      bench: -2,
      view: { yaw: -36, pitch: 40, at: [0, 0, 44], size: 68 },
    },
  },
  {
    id: 'lid',
    chapter: 'Motor',
    title: 'Thread the cable and close the lid',
    next: 'press in the bearing',
    needs: ['lid'],
    does: 'Pass the encoder cable up through the notched post on the lid, with the post at the back. Then press the lid down until its rim meets the box.',
    check: 'The motor’s round collar shows in the centre hole, and the cable slides freely in the post.',
    avoid: 'The cable must come out of the notched post, not beside the motor shaft. There it would rub on the turning arm.',
    labels: [{ text: 'Cable leaves by the notched post', at: [0, 28, 80], unit: 'lid' }],
    shot: {
      on: LIDDED,
      loom: 'lid',
      lift: { lid: { from: [0, 0, 46] } },
      arrive: [{ parts: ['lid'], from: [0, 0, 20] }],
      bench: -2,
      view: { yaw: 34, pitch: 34, at: [0, 4, 58], size: 70 },
    },
  },
  {
    id: 'bearing',
    chapter: 'Arm and encoder',
    title: 'Press the bearing into the arm',
    next: 'slide in the encoder',
    needs: ['arm', 'bearing'],
    does: 'Press the bearing into the round pocket at the tip of the arm until it meets the shoulder. Push on its outer ring only.',
    check: 'The inner ring spins freely.',
    avoid: 'Pushing on the inner ring dents the bearing. It then feels rough, and the pendulum loses its long, free swing.',
    shot: {
      on: ['arm', 'bearing'],
      arrive: [
        { parts: ['arm'], from: [0, 0, 24] },
        { parts: ['bearing'], from: [0, -36, 0] },
      ],
      bench: 74.9,
      view: { yaw: 34, pitch: 20, at: [0, -28, 88], size: 42 },
    },
  },
  {
    id: 'sensor',
    chapter: 'Arm and encoder',
    title: 'Slide the encoder into its slot',
    next: 'connect the encoder cable',
    needs: ['encoder'],
    does: 'Slide the encoder board up into the narrow slot from below, with its small black chip facing the bearing.',
    check: 'Look through the bearing: the chip sits in the middle of the hole.',
    avoid: 'With the chip facing the motor, the encoder cannot see the magnet.',
    labels: [
      { text: 'Chip faces the bearing', at: [0, -49.5, 89], unit: 'arm' },
    ],
    shot: {
      on: ['arm', 'bearing', 'as5600'],
      arrive: [{ parts: ['as5600'], from: [0, 0, -34] }],
      cut: { parts: ['arm', 'bearing'], axis: 'x', at: 0, keep: -1 },
      bench: 46,
      view: { yaw: 62, pitch: 10, at: [0, -34, 84], size: 40 },
    },
  },
  {
    id: 'arm-cable',
    chapter: 'Arm and encoder',
    title: 'Connect the encoder cable',
    next: 'push the arm onto the shaft',
    needs: ['encoder-plugs'],
    does: 'Hold the arm above the motor shaft. Lead the cable around the curved channel under the arm to the encoder. Solder the two small sockets onto its ends, red and black for power, white and yellow for data, and push them onto the encoder’s pins.',
    check: 'Follow each colour from the board to the encoder: VCC, GND, SCL and SDA must match at both ends.',
    avoid: 'Swapping red and black can destroy the encoder.',
    wires: () =>
      ['VCC', 'GND', 'SCL', 'SDA'].map((n) => ({
        parts: [`loom-${n.toLowerCase()}`],
        colour: enc[n].colour,
        name: n === 'VCC' ? '5 V' : n,
        from: enc[n].hole,
        to: n,
      })),
    shot: {
      on: [...LIDDED, ...ARM],
      loom: 'home',
      arrive: [{ parts: ['encoder-socket-power', 'encoder-socket-i2c'], from: [0, 12, 0] }],
      lift: { arm: { from: [0, 0, 52], to: [0, 0, 26] } },
      cut: { parts: ['arm', 'bearing'], axis: 'x', at: 0, keep: -1 },
      bench: -2,
      view: { yaw: 62, pitch: 10, at: [0, -10, 96], size: 50 },
    },
  },
  {
    id: 'arm-on',
    chapter: 'Arm and encoder',
    title: 'Push the arm onto the shaft',
    next: 'fit the magnet',
    needs: [],
    does: 'Line up the flat side of the shaft with the flat side of the hole, and press the arm down by hand.',
    check: 'About 3 mm of space stays between the arm and the lid. The arm turns without touching anything except the post.',
    avoid: 'Do not hammer it. The shaft pushes back on the motor’s bearings.',
    labels: [
      { text: 'Flat side meets flat side', at: [0, -2.4, 86], unit: 'motor' },
      { text: 'About 3 mm', at: [0, -40, 73.5] },
    ],
    shot: {
      on: [...LIDDED, ...ARM],
      loom: 'home',
      lift: { arm: { from: [0, 0, 26] } },
      cut: { parts: ['arm', 'lid', 'bearing'], axis: 'x', at: 0, keep: -1 },
      bench: -2,
      view: { yaw: 62, pitch: 16, at: [0, -10, 74], size: 60 },
    },
  },
  {
    id: 'magnet',
    chapter: 'Pendulum',
    title: 'Fit the magnet',
    next: 'hang the pendulum',
    needs: ['pendulum', 'magnet'],
    does: 'Push the magnet into the small round hole at the end of the pendulum’s pin. Try it without glue first.',
    check: 'It sits straight and in the middle. Test it with [TestEncoder](/build/first-power-on/#2-does-the-encoder-see-the-magnet--testencoder) before you add any glue.',
    avoid: 'It must be the magnet that came with the encoder. An ordinary magnet of the same size does not work.',
    labels: [
      { text: '2p coin sealed inside', at: [0, -65, 25] },
    ],
    shot: {
      on: PENDULUM,
      arrive: [
        { parts: ['pendulum', 'coin'], from: [0, -24, 0] },
        { parts: ['magnet'], from: [0, 24, 0] },
      ],
      cut: { parts: ['pendulum'], axis: 'x', at: 0, keep: -1 },
      bench: 6,
      view: { yaw: 122, pitch: 14, at: [0, -62, 56], size: 46 },
    },
  },
  {
    id: 'pendulum',
    chapter: 'Pendulum',
    title: 'Hang the pendulum',
    next: 'check it by hand',
    needs: [],
    does: 'Slide the pendulum’s pin into the bearing until the cone meets the inner ring.',
    check: 'The magnet stops about 1 mm from the encoder chip without touching it.',
    avoid: 'If the pin is tight, sand it lightly. Do not force it through the bearing.',
    labels: [
      { text: 'Magnet, about 1 mm from the chip', at: [0, -50.3, 89] },
    ],
    shot: {
      on: ALL,
      loom: 'home',
      lift: { pendulum: { from: [0, -44, 0] } },
      cut: { parts: ['arm', 'bearing', 'pendulum'], axis: 'x', at: 0, keep: -1 },
      bench: -2,
      view: { yaw: 62, pitch: 12, at: [0, -40, 70], size: 56 },
    },
  },
  {
    id: 'hand-checks',
    chapter: 'Checks',
    title: 'Check it by hand',
    next: 'see it finished',
    needs: [],
    does: 'With the power off, turn the arm slowly from one side of the post to the other. Then lift the pendulum level and let it go. Leave the arm pointing straight away from the post: the firmware takes the position it starts in as the middle.',
    check: 'The arm never pulls on the cable. The pendulum swings many times, then hangs straight down.',
    avoid: 'A pendulum that stops after two or three swings has too much friction, and no amount of training makes up for that.',
    shot: {
      on: ALL,
      loom: 'home',
      play: 'sweep',
      bench: -2,
      view: { yaw: 24, pitch: 28, at: [0, -6, 56], size: 92 },
    },
  },
  {
    id: 'finished',
    chapter: 'Checks',
    title: 'Built',
    next: '',
    needs: [],
    does: 'The mechanical build is done. Go on to [First power-on](/build/first-power-on/), which tests the Nano, the encoder and the motor one at a time.',
    check: 'Every time you switch on, the arm first points straight away from the post, and the pendulum hangs still.',
    avoid: 'Keep hands and loose cables away from the arm whenever the power is on.',
    shot: {
      on: ALL,
      loom: 'home',
      play: 'balance',
      bench: -2,
      view: { yaw: 38, pitch: 18, at: [0, -14, 62], size: 100 },
    },
  },
];

export const stepIndex = (id: string): number => STEPS.findIndex((s) => s.id === id);
export const DRIVERS: readonly { id: Driver; name: string }[] = [
  { id: 'drv8825', name: 'DRV8825' },
  { id: 'tmc2209', name: 'TMC2209' },
];
