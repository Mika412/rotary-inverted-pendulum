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
    next: 'fit the sockets',
    needs: [],
    does: 'A motor in a box turns an arm, and a pendulum swings freely from the end of it. Everything you need lies on the bench, and each step takes the next parts from it. There is also a [video of the build](https://www.youtube.com/watch?v=rKChjuuR7K8). Drag to look around, and tap any part to see what it is.',
    check: 'You have every part on the [parts list](/build/bom/), and the pendulum was [printed with its coin inside](/build/printing/).',
  },
  {
    id: 'sockets',
    chapter: 'Board',
    title: 'Solder the sockets and the motor header',
    next: 'add the capacitors',
    needs: ['protoboard', 'sockets', 'coil-header'],
    does: 'Lay the board with its printed letters up and column A away from you. The Nano’s two eight-way sockets go in A14 to H14 and E20 to L20. The driver’s go in E4 to L4 and E9 to L9, and the four-pin header in G3 to J3. Turn the board over and solder every pin.',
    check: 'Every strip stands straight. Plug the Nano and the driver in while you solder and they line up by themselves.',
    avoid: 'Solder one pin of each strip first. A crooked strip is easy to fix now and very hard later.',
    labels: [
      { text: 'Nano, rows 14 and 20', at: hole('E20', 8.5), on: 'protoboard' },
      { text: 'Driver, rows 4 and 9', at: hole('E9', 8.5), on: 'protoboard' },
      { text: 'Motor header, G3 to J3', at: hole('I3', 8), on: 'protoboard' },
    ],
  },
  {
    id: 'capacitors',
    chapter: 'Board',
    title: 'Add the two capacitors',
    next: 'fit the power wires',
    needs: ['cap-big', 'cap-small'],
    does: 'Both sit across the 12 V supply, right beside the driver. The black can goes between A5 and C5 with its striped side at C5. The yellow one goes between A4 and C4, either way round.',
    check: 'The pale stripe on the can faces C5, the ground side.',
    avoid: 'An electrolytic capacitor fitted backwards can burst when you switch on.',
    labels: [
      { text: '22 µF, stripe at C5', at: hole('B5', 8), on: 'protoboard' },
      { text: '100 nF', at: hole('B4', 6), on: 'protoboard' },
    ],
  },
  {
    id: 'power-wires',
    chapter: 'Board',
    title: 'Fit the power wires',
    next: 'fit the signal wires',
    needs: ['hookup'],
    does: 'Six short wires carry 12 V, 5 V and ground between the driver and the Nano. Strip 2 mm at each end, bend the ends down and push them through from above. Choose a row to light it up on the board.',
    check: 'Each wire sits in the two holes of its row. They are soldered later, all at once from below.',
    avoid: 'Cut each wire a little long. One that is 2 mm short turns the next joint into a fight.',
    wires: () => POWER.map(wire),
  },
  {
    id: 'signal-wires',
    chapter: 'Board',
    title: 'Fit the three signal wires',
    next: 'solder on the two power leads',
    needs: ['hookup'],
    does: 'These carry step, direction and enable from the Nano to the driver.',
    check: 'Each wire runs from the Nano’s inner socket to the driver’s inner socket.',
    wires: () => SIGNAL.map(wire),
  },
  {
    id: 'leads',
    chapter: 'Board',
    title: 'Solder on the two power leads',
    next: 'attach the encoder cable',
    needs: ['leads', 'spades'],
    does: 'Crimp a spade onto one end of each thick lead and slide its clear sleeve over it. Solder the bare end of the black one into A6 and the short thin black lead into C7, both from above. Lay the red one aside for now.',
    check: 'Pull gently on each spade. The clear sleeves cover all the bare metal.',
    avoid: 'The thick lead into A6 carries +12 V even though the one in the photographed rig is black. Use red if you have it, or mark it.',
    wires: () => [
      { parts: ['power-switched'], colour: 'black', name: '+12 V', from: rig.jack['+12 V'][0], to: 'Switch' },
      { parts: ['gnd-board'], colour: 'black', name: 'GND', from: rig.jack.GND[0], to: 'Jack' },
    ],
    labels: [{ text: 'Black, but this is +12 V', at: [2.99, 29.9, 13], on: 'protoboard' }],
  },
  {
    id: 'encoder-cable',
    chapter: 'Board',
    title: 'Attach the encoder cable',
    next: 'solder the underside',
    needs: ['loom', 'encoder-plugs'],
    does: 'Twist four thin wires together, about 25 cm long, with small sockets on one end: red and black in one, white and yellow in the other. Solder the bare ends between the Nano’s sockets, from above.',
    check: 'Follow each colour from the hole to its socket: VCC, GND, SCL and SDA must match at both ends.',
    avoid: 'Do this before the Nano goes in, because it covers these holes.',
    wires: () => encoderRows(),
  },
  {
    id: 'underside',
    chapter: 'Board',
    title: 'Solder the underside',
    next: 'add the last two ground leads',
    needs: ['solder'],
    does: {
      drv8825: 'Turn the board over. Solder every wire end, then run solder from hole to hole, one row of this list at a time. For the DRV8825 the 5 V run also takes in M0, M1 and M2, which sets 1/32 steps, and RESET is joined to SLEEP.',
      tmc2209: 'Turn the board over. Solder every wire end, then run solder from hole to hole, one row of this list at a time. For the TMC2209, 5 V goes to MS1 only and MS2 stays unconnected, which sets 1/32 steps.',
    },
    check: 'Now use a multimeter, with no module plugged in: 12 V (A5), 5 V (K3) and ground (C5 and L3) must not be connected to each other.',
    avoid: {
      drv8825: 'These joins are only right for a DRV8825. Remove the RESET to SLEEP join before you ever fit a TMC2209.',
      tmc2209: 'Do not join RESET to SLEEP. On this board those pins do something else, and the motor never fully lets go. See [wiring differences](/build/electronics/#wiring--not-a-like-for-like-pin-swap).',
    },
    wires: bridges,
  },
  {
    id: 'ground-leads',
    chapter: 'Board',
    title: 'Add the last two ground leads',
    next: 'push in the Nano',
    needs: ['leads'],
    does: 'With the board still upside down, push the other two thin black leads into K20 and K19 from below and solder them there. The Nano will cover these holes from above. Then turn the board back over.',
    check: 'Both leads come out from under the board at its long front edge, by column N.',
    wires: () => [1, 2].map((i) => ({ parts: [`gnd-loop-${i}`], colour: 'black', name: 'GND', from: rig.jack.GND[i], to: 'Jack' })),
  },
  {
    id: 'nano',
    chapter: 'Board',
    title: 'Push in the Nano',
    next: 'push in the driver',
    needs: ['nano'],
    does: 'Solder pins to the Nano only from D2 to D9 and from A4 to VIN: the sockets take no others, and pins beside the USB socket would hit the board. The USB socket points away from column N and hangs over the edge, because it has to reach the back panel.',
    check: 'The pin marked VIN sits at L20, and D2 sits at H14. Press on both long edges, not on the chip.',
    labels: [{ text: 'USB over the edge', at: [-25, 42, 25], on: 'nano' }],
  },
  {
    id: 'driver',
    chapter: 'Board',
    title: 'Push in the motor driver',
    next: 'put feet under the box',
    needs: ['drv8825|tmc2209'],
    does: 'Point the end with the small round trimmer at the capacitors. Start all 16 pins, then press evenly on the board’s edges.',
    check: {
      drv8825: 'The corner pin marked VMOT sits at E4, on the short red wire.',
      tmc2209: 'The corner pin marked VM sits at E4, on the short red wire. No photo of the real rig shows this board, so check yours against its own markings.',
    },
    avoid: 'Fitted backwards, the driver can be destroyed the moment you switch on.',
    labels: [
      { text: 'Trimmer end', at: [-1.35, 18.05, 25.5], on: 'protoboard' },
      { text: 'Capacitors', at: hole('B5', 8), on: 'protoboard' },
    ],
  },
  {
    id: 'feet',
    chapter: 'Box and power',
    title: 'Stick feet under the box',
    next: 'lower the board in',
    needs: ['base', 'feet'],
    does: 'Turn the empty box over and press a rubber foot into each of the four shallow recesses underneath.',
    check: 'The box stands still when you nudge it. Without feet it can walk across the table while the pendulum swings up.',
  },
  {
    id: 'board-in',
    chapter: 'Box and power',
    title: 'Lower the board into the box',
    next: 'fit the power jack',
    needs: [],
    does: 'Hold all the loose leads up, so that none ends up under the board. Go in at a slant: the USB socket into its slot in the back panel first, then the front edge down until the corners drop into the four brackets. Lead the encoder cable up the corner beside the Nano and over the edge.',
    check: 'A USB-C cable plugs in from outside.',
    labels: [
      { text: 'USB lines up with its slot', at: [-25.4, 41, 25] },
      { text: 'Corner bracket', at: [22.4, -4.5, 12] },
    ],
  },
  {
    id: 'jack',
    chapter: 'Box and power',
    title: 'Fit the power jack',
    next: 'clip in the switch',
    needs: ['jack'],
    does: 'Push the jack through the small round hole from outside. Screw the nut on from inside the box and tighten it.',
    check: 'The jack does not turn when you push a plug in.',
    labels: [{ text: 'Nut on the inside', at: [-4.25, 37.4, 31] }],
  },
  {
    id: 'switch',
    chapter: 'Box and power',
    title: 'Clip in the switch',
    next: 'solder ground to the jack',
    needs: ['switch'],
    does: 'Push the switch into the large hole from outside until it clicks. Its two flat contacts point into the box.',
    check: 'It sits flat against the panel and does not turn.',
  },
  {
    id: 'ground',
    chapter: 'Box and power',
    title: 'Solder ground to the jack',
    next: 'connect the 12 V side',
    needs: [],
    does: 'Slip one piece of heat shrink over all three thin black leads first. Twist their ends together, solder them to the jack’s outer contact, then slide the heat shrink over the joint and shrink it.',
    check: 'The sleeve covers all the bare metal.',
    avoid: 'Heat shrink will not go on after the joint is made. Put it on the wires first.',
    wires: () => rig.jack.GND.map((to, i) => ({ parts: [['gnd-board', 'gnd-loop-1', 'gnd-loop-2'][i]], colour: 'black', name: 'GND', from: 'Jack', to })),
    labels: [{ text: 'Outer contact: ground', at: [-7, 30, 26] }],
  },
  {
    id: 'power',
    chapter: 'Box and power',
    title: 'Connect the 12 V side',
    next: 'set the motor current',
    needs: ['leads'],
    does: 'Slip heat shrink onto the red lead, solder it to the jack’s centre contact, cover the joint and shrink it. Then push its spade onto one contact of the switch, and the spade of the lead from A6 onto the other.',
    check: 'Use a multimeter with nothing plugged in: A6 and C7 must not be connected. The jack’s centre contact connects to A6 only when the switch is on.',
    avoid: 'Lay the thick leads down beside the driver. The motor sits close above them.',
    wires: () => [
      { parts: ['power-in', 'shrink-plus'], colour: 'red', name: '+12 V', from: 'Jack centre', to: 'Switch' },
      { parts: ['power-switched'], colour: 'black', name: '+12 V', from: 'Switch', to: rig.jack['+12 V'][0] },
    ],
    labels: [{ text: 'Black, but this is +12 V', at: [12.4, -14.4, 32.9] }],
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
    labels: [{ text: { drv8825: 'Trimmer, 0.45 V', tmc2209: 'Trimmer, 0.9 V' }, at: [-1.35, 18.05, 25.5], on: 'protoboard' }],
  },
  {
    id: 'bracket',
    chapter: 'Motor',
    title: 'Press the motor into its bracket',
    next: 'stick on the heat sink',
    needs: ['motor', 'bracket'],
    does: 'Turn the motor so its white socket sits in the wide gap of the bracket. Push it down between the four corners until it rests on the thin webs.',
    check: 'The motor cannot turn or rock in the bracket. No screws are used.',
    labels: [{ text: 'White socket in the wide gap', at: [-24, 0, 51], on: 'bracket' }],
  },
  {
    id: 'heatsink',
    chapter: 'Motor',
    title: 'Stick the heat sink underneath',
    next: 'plug the motor cable into the board',
    needs: ['motor-sink'],
    does: 'Turn the unit over. The opening under the bracket is a square turned by 45 degrees. Turn the heat sink to match, peel its film and press it onto the back of the motor.',
    check: 'It sits flat and touches the motor all over.',
  },
  {
    id: 'motor-cable',
    chapter: 'Motor',
    title: 'Plug the motor cable into the board',
    next: 'lower the motor in',
    needs: ['motor-cable'],
    does: 'Wind the spare length into a flat coil, tie it, and lay it along the front wall. The black plug goes onto the four-pin header beside the driver. Hang the white one over the side of the box.',
    check: 'The switch is off. The coil lies flat and clear of the driver’s heat sink.',
    avoid: {
      drv8825: 'The photos do not show which way round the black plug sits. If the arm later turns the wrong way, switch off and turn this plug around.',
      tmc2209: 'The TMC2209 orders the coils differently. On the original rig, turning the black plug around from its DRV8825 position worked. The picture does not show that, so check your coils with a multimeter as the [electronics page](/build/electronics/#wiring--not-a-like-for-like-pin-swap) explains.',
    },
    labels: [
      { text: 'Black plug on G3 to J3', at: [9.8, 6, 25] },
    ],
  },
  {
    id: 'motor-in',
    chapter: 'Motor',
    title: 'Lower the motor in and plug it in',
    next: 'thread the cable and close the lid',
    needs: [],
    does: 'Turn the unit so the motor’s white socket faces the wall beside the Nano. Lower it straight down until all four yellow arms rest on the ledges. Then reach down between the motor and the wall and push the white plug in.',
    check: 'The motor’s metal face sits about 1 mm below the rim of the box.',
    avoid: 'Look underneath as it goes down. The bracket must not pinch the thick leads or the coiled cable.',
    labels: [
      { text: 'White plug beside the Nano', at: [-26, 0, 51], on: 'bracket' },
      { text: 'Arms land on the ledges', at: [0, 39, 47], on: 'bracket' },
    ],
  },
  {
    id: 'lid',
    chapter: 'Motor',
    title: 'Thread the cable and close the lid',
    next: 'press in the bearing',
    needs: ['lid'],
    does: 'Hold the encoder cable straight up and lower the lid over it, post at the back, so that the cable comes through the wide hole in the middle. Slide the cable sideways along the slit into the notched post. Then press the lid down until its rim meets the box.',
    check: 'The motor’s round collar shows in the centre hole, and the cable slides freely in the post.',
    avoid: 'The cable must come out of the notched post, not beside the motor shaft. There it would rub on the turning arm.',
    labels: [{ text: 'Cable leaves by the notched post', at: [0, 28, 80], on: 'lid' }],
  },
  {
    id: 'bearing',
    chapter: 'Arm and encoder',
    title: 'Press the bearing into the arm',
    next: 'plug in the encoder',
    needs: ['arm', 'bearing'],
    does: 'Press the bearing into the round pocket at the tip of the arm until it meets the shoulder. Push on its outer ring only.',
    check: 'The inner ring spins freely.',
    avoid: 'Pushing on the inner ring dents the bearing. It then feels rough, and the pendulum loses its long, free swing.',
  },
  {
    id: 'sensor',
    chapter: 'Arm and encoder',
    title: 'Plug in the encoder and slide it into the arm',
    next: 'press the cable into the arm',
    needs: ['encoder'],
    does: 'Hold the arm upside down above the box, its short end at the post. Push the two sockets onto the encoder’s pins, red and black for power, white and yellow for data. Then slide the encoder into its slot from the open underside, with its small black chip facing the bearing.',
    check: 'Look through the bearing: the chip sits in the middle of the hole.',
    avoid: 'Swapping red and black can destroy the encoder. With the chip facing the motor, it cannot see the magnet.',
    labels: [{ text: 'Chip faces the bearing', at: [0, -49.5, 80], on: 'arm' }],
    wires: () => encoderRows(),
  },
  {
    id: 'arm-cable',
    chapter: 'Arm and encoder',
    title: 'Press the cable into the arm',
    next: 'push the arm onto the shaft',
    needs: [],
    does: 'With the arm still upside down, press the cable into the narrow groove. It runs from the encoder around the shaft hole and out at the short end.',
    check: 'No wire stands out of the groove, and a loose loop is left between the arm and the post.',
    avoid: 'A wire that sticks out rubs on the lid with every turn.',
    labels: [{ text: 'Groove around the shaft hole', at: [-4.4, -4, 76], on: 'arm' }],
  },
  {
    id: 'arm-on',
    chapter: 'Arm and encoder',
    title: 'Push the arm onto the shaft',
    next: 'fit the magnet',
    needs: [],
    does: 'Turn the arm over, back the right way up. Line up the flat side of the shaft with the flat side of the hole, and press the arm down by hand.',
    check: 'About 3 mm of space stays between the arm and the lid. The arm turns without touching anything except the post.',
    avoid: 'Do not hammer it. The shaft pushes back on the motor’s bearings.',
    labels: [
      { text: 'Flat side meets flat side', at: [0, -2.4, 86], on: 'motor-shaft' },
      { text: 'About 3 mm', at: [0, -40, 73.5] },
    ],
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
      { text: '2p coin sealed inside', at: [0, -65, 25], on: 'pendulum' },
    ],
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
  },
  {
    id: 'hand-checks',
    chapter: 'Checks',
    title: 'Check it by hand',
    next: 'see it finished',
    needs: [],
    play: 'sweep',
    does: 'With the power off, turn the arm slowly from one side of the post to the other. Then lift the pendulum level and let it go. Leave the arm pointing straight away from the post: the firmware takes the position it starts in as the middle.',
    check: 'The arm never pulls on the cable. The pendulum swings many times, then hangs straight down.',
    avoid: 'A pendulum that stops after two or three swings has too much friction, and no amount of training makes up for that.',
  },
  {
    id: 'finished',
    chapter: 'Checks',
    title: 'Built',
    next: '',
    needs: [],
    play: 'balance',
    does: 'The mechanical build is done. Go on to [First power-on](/build/first-power-on/), which tests the Nano, the encoder and the motor one at a time.',
    check: 'Every time you switch on, the arm first points straight away from the post, and the pendulum hangs still.',
    avoid: 'Keep hands and loose cables away from the arm whenever the power is on.',
  },
];

export const stepIndex = (id: string): number => STEPS.findIndex((s) => s.id === id);
export const DRIVERS: readonly { id: Driver; name: string }[] = [
  { id: 'drv8825', name: 'DRV8825' },
  { id: 'tmc2209', name: 'TMC2209' },
];
