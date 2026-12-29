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

const POWER = ['vmot', 'gnd-link', 'vin', 'gnd-nano', 'v5-driver', 'v5-mode'];
const SIGNAL = ['step', 'enable', 'dir'];
const encoderRows = (): WireRow[] =>
  ['VCC', 'GND', 'SCL', 'SDA'].map((n) => ({ parts: [`enc-${n.toLowerCase()}`], colour: enc[n].colour, name: n === 'VCC' ? '5 V' : n, from: enc[n].hole, to: n }));

export const STEPS: readonly Step[] = [
  {
    id: 'overview',
    chapter: 'Start',
    title: 'What you are building',
    next: 'start with the board',
    needs: [],
    does: 'A motor in a box turns an arm, and a pendulum swings freely from the end of it. These are all the parts. There is also a [video of the build](https://www.youtube.com/watch?v=rKChjuuR7K8). Drag to look around, and tap a part to see what it is.',
    check: 'You have everything on the [parts list](/build/bom/), and the pendulum was [printed with its coin inside](/build/printing/).',
  },
  {
    id: 'sockets',
    chapter: 'Board',
    title: 'Fit the sockets and capacitors',
    next: 'add the short wires',
    needs: ['protoboard', 'sockets', 'coil-header', 'cap-big', 'cap-small'],
    does: 'Lay the board with its letters up. The Nano’s sockets go in E20 to L20 and A14 to H14, the driver’s in E9 to L9 and E4 to L4, and the motor header in G3 to J3. The black capacitor goes between A5 and C5, the yellow one between A4 and C4.',
    check: 'The pale stripe on the black capacitor faces C5, the ground side.',
    avoid: 'Fitted backwards, this capacitor can burst when you switch on.',
    labels: [
      { text: 'Nano', at: hole('E20', 8.5), on: 'protoboard' },
      { text: 'Driver', at: hole('E9', 8.5), on: 'protoboard' },
      { text: 'Stripe at C5', at: hole('C5', 8), on: 'protoboard' },
    ],
  },
  {
    id: 'wires',
    chapter: 'Board',
    title: 'Fit the nine short wires',
    next: 'solder underneath',
    needs: ['hookup'],
    does: 'Strip 2 mm at each end, bend the ends down and push them through from above. Choose a row to light it up on the board.',
    check: 'Each wire sits in the two holes of its row.',
    wires: () => [...POWER, ...SIGNAL].map(wire),
  },
  {
    id: 'underside',
    chapter: 'Board',
    title: 'Solder underneath',
    next: 'add the loose cables',
    needs: ['solder', 'leads'],
    does: {
      drv8825: 'Turn the board over. Solder every pin and wire end, then join the holes of each row with solder. For the DRV8825 the 5 V run also takes in M0, M1 and M2, which sets 1/32 steps, and RESET is joined to SLEEP. Last, solder two thin black leads into K20 and K19, turn the board back and bend them up at its front edge.',
      tmc2209: 'Turn the board over. Solder every pin and wire end, then join the holes of each row with solder. For the TMC2209, 5 V goes to MS1 only and MS2 stays unconnected, which sets 1/32 steps. Last, solder two thin black leads into K20 and K19, turn the board back and bend them up at its front edge.',
    },
    check: 'With a multimeter: 12 V (A5), 5 V (K3) and ground (C5 and L3) are not connected to each other. Leave A6, C7, E19, F19, J18 and K18 open for the next step.',
    avoid: {
      drv8825: 'Remove the RESET to SLEEP join before you ever fit a TMC2209.',
      tmc2209: 'Do not join RESET to SLEEP. On this board those pins do something else. See [wiring differences](/build/electronics/#wiring--not-a-like-for-like-pin-swap).',
    },
    wires: (driver) => [...bridges(driver), ...[1, 2].map((i) => ({ parts: [`gnd-loop-${i}`], colour: 'black', name: 'GND', from: rig.jack.GND[i], to: 'Jack' }))],
  },
  {
    id: 'leads',
    chapter: 'Board',
    title: 'Solder on the loose cables',
    next: 'push in the two modules',
    needs: ['leads', 'spades', 'loom', 'encoder-plugs'],
    does: 'From above, solder the thick lead with its spade into A6 and the short thin black one into C7. Then solder the encoder cable, four thin wires twisted together, between the Nano’s sockets.',
    check: 'Follow each encoder wire from its hole to its plug: VCC, GND, SCL and SDA match at both ends.',
    avoid: 'The thick lead into A6 carries +12 V, even though it is black on the photographed rig. Use red if you have it, or mark it.',
    wires: () => [
      { parts: ['power-switched'], colour: 'black', name: '+12 V', from: rig.jack['+12 V'][0], to: 'Switch' },
      { parts: ['gnd-board'], colour: 'black', name: 'GND', from: rig.jack.GND[0], to: 'Jack' },
      ...encoderRows(),
    ],
    labels: [{ text: 'Black, but this is +12 V', at: [2.99, 29.9, 13], on: 'protoboard' }],
  },
  {
    id: 'modules',
    chapter: 'Board',
    title: 'Push in the Nano and the driver',
    next: 'put the board in the box',
    needs: ['nano', 'drv8825|tmc2209'],
    does: 'The Nano goes in with its USB socket over the edge of the board, away from the two leads you bent up. The driver goes in with its small round trimmer towards the capacitors. Press on the edges, not on the chips.',
    check: {
      drv8825: 'VIN on the Nano sits at L20. VMOT on the driver sits at E4, on the short red wire.',
      tmc2209: 'VIN on the Nano sits at L20. VM on the driver sits at E4, on the short red wire. No photo of the real rig shows this driver, so check yours against its own markings.',
    },
    avoid: 'Fitted backwards, the driver can be destroyed the moment you switch on.',
    labels: [
      { text: 'USB over the edge', at: [-25, 42, 25], on: 'nano' },
      { text: 'Trimmer', at: [-1.35, 18.05, 25.5], on: 'protoboard' },
    ],
  },
  {
    id: 'board-in',
    chapter: 'Box and power',
    title: 'Put the board in the box',
    next: 'fit the jack and the switch',
    needs: ['base', 'feet'],
    does: 'Tip the box on its back and press the four feet into the recesses underneath. Stand it up again and lower the board in at a slant: the USB socket into its slot in the back first, then the front edge down.',
    check: 'All the loose leads stand up, and the encoder cable hangs over the side of the box.',
    labels: [{ text: 'USB in its slot', at: [-25.4, 41, 25] }],
  },
  {
    id: 'jack',
    chapter: 'Box and power',
    title: 'Fit the power jack and the switch',
    next: 'connect them',
    needs: ['jack', 'switch'],
    does: 'Push the jack through the small hole from behind and screw its nut on from inside. Push the switch into the large hole until it clicks.',
    check: 'Neither of them turns.',
    labels: [{ text: 'Nut on the inside', at: [-4.25, 37.4, 31] }],
  },
  {
    id: 'power',
    chapter: 'Box and power',
    title: 'Connect the jack and the switch',
    next: 'set the motor current',
    needs: ['leads'],
    does: 'Hold the three thin black leads side by side and slide the black heat shrink over them. Solder them to the jack’s outer contact, then slide the sleeve over the joint and shrink it. Do the same with the red lead and the centre contact. Then push the spades onto the two flat blades of the switch, red below and black above.',
    check: 'With a multimeter: A6 and C7 are not connected. The jack’s centre connects to A6 only when the switch is on.',
    avoid: 'The supply needs its plus on the centre of the plug. Look for the polarity symbol on its label: the other way round, it can destroy the driver and the Nano.',
    wires: () => [
      ...rig.jack.GND.map((from, i) => ({ parts: [['gnd-board', 'gnd-loop-1', 'gnd-loop-2'][i]], colour: 'black', name: 'GND', from, to: 'Jack, outer' })),
      { parts: ['power-in', 'shrink-plus'], colour: 'red', name: '+12 V', from: 'Jack, centre', to: 'Switch' },
      { parts: ['power-switched'], colour: 'black', name: '+12 V', from: 'Switch', to: rig.jack['+12 V'][0] },
    ],
  },
  {
    id: 'current',
    chapter: 'Box and power',
    title: 'Set the motor current',
    next: 'put the motor in its bracket',
    needs: [],
    does: {
      drv8825: 'Do this before the motor is connected. Tape over the plugs of the encoder cable, plug in the 12 V supply and switch on. With the black probe on ground and the red one on the trimmer, turn it until you read 0.45 V. Then switch off.',
      tmc2209: 'Do this before the motor is connected. Tape over the plugs of the encoder cable, plug in the 12 V supply and switch on. With the black probe on ground and the red one on the trimmer, turn it until you read about 0.9 V. Then switch off.',
    },
    check: 'Later, after a few minutes of running, the motor feels warm but never too hot to touch.',
    avoid: {
      drv8825: 'Never plug or unplug the motor while the power is on. The TMC2209 needs a different voltage, so do not copy this number to one.',
      tmc2209: 'Many boards arrive set to 1.2 V or more, which burns the motor within minutes. See the [electronics page](/build/electronics/#vref--current-tuning--the-tmc2209-sets-rms-not-peak).',
    },
    labels: [{ text: { drv8825: 'Trimmer, 0.45 V', tmc2209: 'Trimmer, 0.9 V' }, at: [-1.35, 18.05, 25.5], on: 'protoboard' }],
  },
  {
    id: 'motor',
    chapter: 'Motor',
    title: 'Put the motor in its bracket',
    next: 'plug in the motor cable',
    needs: ['motor', 'bracket', 'motor-sink'],
    does: 'Push the motor down between the four corners of the bracket, its white socket in the wide gap. Peel the film off the heat sink and press the motor down onto it. The heat sink sits turned by 45 degrees.',
    check: 'The motor cannot turn or rock. No screws are used.',
    labels: [{ text: 'White socket in the wide gap', at: [-24, 0, 51], on: 'bracket' }],
  },
  {
    id: 'motor-cable',
    chapter: 'Motor',
    title: 'Plug the motor cable into the board',
    next: 'put the motor in',
    needs: ['motor-cable'],
    does: 'Wind the spare cable into a flat coil and tie it. Set it along the front wall and push the black plug onto the four pins beside the driver.',
    check: 'The switch is off, and the coil stays clear of the driver’s heat sink.',
    avoid: {
      drv8825: 'Seen from above, the first move of the `TestMotor` sketch must turn the arm counter-clockwise. If it turns clockwise, switch off and turn this plug around.',
      tmc2209: 'The two wires of one motor coil belong side by side: one coil on G3 and H3, the other on I3 and J3. Find the pairs with a multimeter: only the wires of one coil are connected. The original rig needed this plug turned around when the TMC2209 replaced the DRV8825. Seen from above, the first move of the `TestMotor` sketch must turn the arm counter-clockwise. If it turns clockwise, switch off and turn this plug around.',
    },
    labels: [{ text: 'Black plug on G3 to J3', at: [9.8, 6, 25] }],
  },
  {
    id: 'motor-in',
    chapter: 'Motor',
    title: 'Put the motor in',
    next: 'close the lid',
    needs: [],
    does: 'Hold the motor over the box and push the white plug into it. Then lower it until the four yellow arms rest on the ledges.',
    check: 'The motor’s metal face sits about 1 mm below the rim of the box.',
    labels: [{ text: 'White plug, on the Nano’s side', at: [-26, 0, 51], on: 'bracket' }],
  },
  {
    id: 'lid',
    chapter: 'Motor',
    title: 'Close the lid',
    next: 'fit the encoder',
    needs: ['lid'],
    does: 'Hold the lid over the box and bring the encoder cable up through the round hole. Slide the lid until the cable sits in the notched post. Then press the lid down.',
    check: 'The cable comes out of the post and slides freely in it.',
    labels: [{ text: 'Cable leaves by the notched post', at: [0, 28, 80], on: 'lid' }],
  },
  {
    id: 'sensor',
    chapter: 'Arm and encoder',
    title: 'Fit the bearing and the encoder',
    next: 'put the arm on',
    needs: ['arm', 'bearing', 'encoder'],
    does: 'Press the bearing into the tip of the arm and lay the arm on its back on the lid. Push the two plugs onto the encoder, red and black for power, white and yellow for data. Slide the encoder into the pocket, chip towards the bearing, and press the cable into the groove.',
    check: 'Seen through the bearing, the chip is in the middle of the hole.',
    avoid: 'Swapping red and black can destroy the encoder.',
    wires: () => encoderRows(),
  },
  {
    id: 'arm-on',
    chapter: 'Arm and encoder',
    title: 'Put the arm on',
    next: 'hang the pendulum',
    needs: [],
    does: 'Turn the arm over and press it onto the shaft by hand, flat side to flat side.',
    check: 'About 3 mm stay free between the arm and the lid.',
    labels: [{ text: 'About 3 mm', at: [0, -40, 73.5] }],
  },
  {
    id: 'pendulum',
    chapter: 'Pendulum',
    title: 'Hang the pendulum',
    next: 'see it finished',
    needs: ['pendulum', 'magnet'],
    does: 'Push the magnet into the end of the pendulum’s pin, then slide the pin into the bearing until it stops. Try it without glue first.',
    check: 'The magnet stops about 1 mm from the encoder chip without touching it, and the pendulum swings many times before it stops.',
    avoid: 'It must be the magnet that came with the encoder. An ordinary magnet of the same size does not work.',
    labels: [{ text: 'Magnet, about 1 mm from the chip', at: [0, -50.3, 89] }],
  },
  {
    id: 'finished',
    chapter: 'Checks',
    title: 'Built',
    next: '',
    needs: [],
    play: 'balance',
    does: 'The mechanical build is done. With the power off, turn the arm slowly from side to side: it must never pull on the cable. Then go on to [First power-on](/build/first-power-on/), which tests the Nano, the encoder and the motor one at a time.',
    check: 'Every time you switch on, the arm first points straight away from the post, and the pendulum hangs still.',
    avoid: 'Keep hands and loose cables away from the arm whenever the power is on.',
  },
];

export const stepIndex = (id: string): number => STEPS.findIndex((s) => s.id === id);
export const DRIVERS: readonly { id: Driver; name: string }[] = [
  { id: 'drv8825', name: 'DRV8825' },
  { id: 'tmc2209', name: 'TMC2209' },
];
