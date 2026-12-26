/** Names and specs for everything you can tap, and the model pieces that make up each part. */

export interface PartInfo {
  name: string;
  spec: string;
  pieces: readonly string[];
}

export const PARTS: Record<string, PartInfo> = {
  base: { name: 'Box', spec: 'Printed from base.stl. 87 x 87 x 70 mm.', pieces: ['base'] },
  lid: { name: 'Lid', spec: 'Printed from lid.stl. The notched post guides the encoder cable and stops the arm.', pieces: ['lid'] },
  bracket: { name: 'Motor bracket', spec: 'Printed from motor plate.stl. Four arms rest on ledges inside the box.', pieces: ['bracket'] },
  arm: { name: 'Arm', spec: 'Printed from arm.stl. D-shaped bore for the motor shaft, slot for the encoder, pocket for the bearing.', pieces: ['arm'] },
  pendulum: { name: 'Pendulum', spec: 'Printed from pendulum.stl, with a 2p coin sealed inside.', pieces: ['pendulum', 'coin'] },
  feet: { name: 'Rubber feet', spec: 'Four stick-on bumpers, up to 9 x 9 mm. Optional.', pieces: ['foot-1', 'foot-2', 'foot-3', 'foot-4'] },
  protoboard: { name: 'Protoboard', spec: '40 x 60 mm, double-sided. Columns A to N, rows 1 to 20.', pieces: ['protoboard'] },
  solder: { name: 'Solder bridges', spec: 'Neighbouring holes joined on the underside of the board.', pieces: ['solder-side'] },
  sockets: { name: 'Module sockets', spec: 'Female headers, 2.54 mm pitch. The Nano and the driver plug into them.', pieces: ['nano-socket-a', 'nano-socket-d', 'driver-socket-motor', 'driver-socket-logic'] },
  'coil-header': { name: 'Motor header', spec: 'Four-pin male header, 2.54 mm pitch.', pieces: ['header-coil'] },
  'cap-big': { name: 'Electrolytic capacitor', spec: '22 µF, 25 V. The stripe marks the negative leg.', pieces: ['cap-electrolytic'] },
  'cap-small': { name: 'Ceramic capacitor', spec: '100 nF, marked 104. Fits either way round.', pieces: ['cap-ceramic'] },
  hookup: { name: 'Hookup wire', spec: 'Thin insulated wire for the joints on the board.', pieces: ['vmot', 'gnd-link', 'v5-driver', 'vin', 'gnd-nano', 'v5-mode', 'step', 'enable', 'dir'] },
  nano: { name: 'Arduino Nano', spec: 'ATmega328P, 16 MHz, USB-C.', pieces: ['nano'] },
  drv8825: { name: 'DRV8825 driver', spec: 'Stepper driver with a heat sink. The small round trimmer sets the motor current.', pieces: ['driver-drv8825'] },
  tmc2209: { name: 'TMC2209 driver', spec: 'Quieter stepper driver, V2.0 board with a heat sink. The trimmer sets the motor current.', pieces: ['driver-tmc2209'] },
  jack: { name: 'Power jack', spec: 'Panel-mount barrel socket, 5.5 x 2.1 mm, with a hex nut.', pieces: ['jack', 'jack-nut'] },
  switch: { name: 'Rocker switch', spec: '20 mm round, 12 V DC. Clips into the back panel.', pieces: ['switch'] },
  leads: { name: 'Power leads', spec: 'Thick leads for 12 V, thin black leads for ground. Heat shrink over the jack joints.', pieces: ['power-in', 'power-switched', 'shrink-plus', 'shrink-minus', 'gnd-board', 'gnd-loop-1', 'gnd-loop-2'] },
  spades: { name: 'Spade terminals', spec: 'Two crimped female spades in clear sleeves.', pieces: ['spade-in', 'spade-switched', 'sleeve-in', 'sleeve-switched'] },
  motor: { name: 'Stepper motor', spec: 'NEMA17 17HS4023, 1 A, 5 mm shaft with a flat.', pieces: ['motor', 'motor-shaft'] },
  'motor-sink': { name: 'Motor heat sink', spec: 'Aluminium, 40 x 40 mm, with an adhesive pad.', pieces: ['motor-heatsink'] },
  'motor-cable': { name: 'Motor cable', spec: 'Four-wire ribbon, about 1 m. White plug for the motor, black plug for the board.', pieces: ['motor-plug', 'coil-plug', 'coil-red', 'coil-blue', 'coil-green', 'coil-black', 'hank'] },
  loom: { name: 'Encoder cable', spec: 'Four thin wires twisted together, about 25 cm.', pieces: ['enc-vcc', 'enc-gnd', 'enc-scl', 'enc-sda'] },
  bearing: { name: '608 bearing', spec: '8 x 22 x 7 mm. A shielded 608ZZ or a skate bearing, not the rubber-sealed 608RS.', pieces: ['bearing'] },
  encoder: { name: 'AS5600 encoder', spec: 'Magnetic angle sensor, 12-bit, I²C.', pieces: ['as5600'] },
  'encoder-plugs': { name: 'Encoder sockets', spec: 'Female headers on the end of the cable: three-way for power, four-way for data.', pieces: ['encoder-socket-power', 'encoder-socket-i2c'] },
  iron: { name: 'Soldering iron', spec: 'Any iron with a fine tip.', pieces: ['iron', 'iron-rest'] },
  solder_wire: { name: 'Solder', spec: 'Thin rosin-core solder, below 1 mm.', pieces: ['solder-spool', 'feed'] },
  holder: { name: 'Board holder', spec: 'Holds the board by its short edges and turns it over. Optional: anything that keeps the board still will do.', pieces: ['holder', 'jaw-left', 'jaw-right'] },
  screwdriver: { name: 'Small screwdriver', spec: 'For the trimmer on the driver.', pieces: ['screwdriver'] },
  magnet: { name: 'Magnet', spec: 'Small disc magnetised across its width. Comes with the encoder.', pieces: ['magnet'] },
};

/** Model piece to the part it belongs to. */
export const PART_OF: Record<string, string> = Object.fromEntries(
  Object.entries(PARTS).flatMap(([key, p]) => p.pieces.map((id) => [id, key]))
);
