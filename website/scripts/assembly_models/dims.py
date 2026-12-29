"""Every dimension and placement of the rig, in millimetres. One source of truth.

The renders, the GLB export, the checks and the website all read this file (the
website through layout.json, which `export.py` writes from it).

World frame = the frame of model/meshes/base.stl: origin on the enclosure floor
axis, +z up, +y towards the back wall (USB, jack, switch), so +x is the switch
side. Provenance is given beside each number: "mesh" was measured on the STL,
"photo" was read from the reference photos through a homography fitted to the
protoboard's own hole grid (0.08 mm mean residual), "spec" is a datasheet or the
bill of materials.
"""
from __future__ import annotations

import math

# --- enclosure (mesh) ------------------------------------------------------
BASE_H = 70.0
WALL_OUT, WALL_IN = 43.6, 41.6
FLOOR_TOP = 3.0
BACK_PANEL = {
    "usb": (-25.42, 25.0),
    "jack": (-4.25, 25.0),
    "switch": (20.95, 25.0),
}
LID_Z = 70.0          # seam; plate is 2 mm, wire boss reaches 10 mm
LID_BOSS = (0.0, 28.0)
PLATE_Z = 43.9        # ledge the bracket's arms land on
# The bracket's wide gap is on its own +y; the photo shows the plug facing the
# wall beside the Nano (-x), so the bracket goes in turned a quarter.
PLATE_ROT = math.pi / 2

# --- protoboard ------------------------------------------------------------
PCB_T = 1.6                       # spec
BOARD_W, BOARD_D = 60.0, 40.0     # spec
BOARD_C = (-8.44, 13.40)          # mesh: centre of the four corner brackets
BOARD_Z = 9.12                    # mesh: bracket shelf
BOARD_TOP = BOARD_Z + PCB_T
PITCH = 2.54
COLS = "ABCDEFGHIJKLMN"           # photo: printed on the board, A at the back wall
ROWS = 20                         # photo: printed on the board, 1 at the switch end


def hole(addr: str, dz: float = 0.0) -> tuple[float, float, float]:
    """World position of a protoboard hole, at the board's top face: hole('A3')."""
    c, r = COLS.index(addr[0]), int(addr[1:])
    x = BOARD_C[0] + 9.5 * PITCH - PITCH * (r - 1)
    y = BOARD_C[1] + 6.5 * PITCH - PITCH * c
    return (x, y, BOARD_TOP + dz)


# --- modules on headers (photo) --------------------------------------------
SOCKET_H = 8.5                    # spec: 2.54 mm female header
SPACER_H = 2.54                   # spec: male header's plastic
MODULE_Z = BOARD_TOP + SOCKET_H + SPACER_H   # underside of a socketed module

NANO_L, NANO_W = 43.2, 18.0       # spec
NANO_D_ROW, NANO_A_ROW = 14, 20   # photo
# index 0 is the USB end. D9 (index 3) sits over column A.
NANO_D = ["D12", "D11", "D10", "D9", "D8", "D7", "D6", "D5", "D4", "D3", "D2", "GND", "RST", "RX0", "TX1"]
NANO_A = ["D13", "3V3", "REF", "A0", "A1", "A2", "A3", "A4", "A5", "A6", "A7", "5V", "RST", "GND", "VIN"]
NANO_FITTED = {"D": ["D9", "D8", "D6", "D5", "D4", "D3", "D2"],
               "A": ["A4", "A5", "A6", "A7", "5V", "RST", "GND", "VIN"]}   # photo: soldered pins


def nano_hole(side: str, pin: str) -> str:
    names, row = (NANO_D, NANO_D_ROW) if side == "D" else (NANO_A, NANO_A_ROW)
    return f"{COLS[names.index(pin) - 3]}{row}"


DRV_L, DRV_W = 20.32, 15.24       # spec
DRV_MOTOR_ROW, DRV_LOGIC_ROW = 4, 9   # photo
# Column E first.
DRV8825 = {"motor": ["VMOT", "GND", "2B", "1B", "1A", "2A", "FLT", "GND2"],
           "logic": ["EN", "M0", "M1", "M2", "RST", "SLP", "STEP", "DIR"]}
# electronics.md: coil order differs, positions 4-5 are the UART, 6 is CLK.
TMC2209 = {"motor": ["VMOT", "GND", "2A", "1A", "1B", "2B", "VIO", "GND2"],
           "logic": ["EN", "MS1", "MS2", "UART_TX", "UART_RX", "CLK", "STEP", "DIR"]}


def drv_hole(side: str, pin: str, table=DRV8825) -> str:
    row = DRV_MOTOR_ROW if side == "motor" else DRV_LOGIC_ROW
    return f"{COLS[4 + table[side].index(pin)]}{row}"


COIL_HEADER = ["G3", "H3", "I3", "J3"]   # photo: 4-pin male header beside the driver
CAP_ELEC = {"plus": "A5", "minus": "C5", "d": 4.0, "h": 7.0}       # photo: 22 uF 25 V, 4 mm can (17.5 px/mm in the overhead view)
CAP_CER = {"plus": "A4", "minus": "C4"}                             # photo

# --- motor (spec, cross-checked) -------------------------------------------
MOTOR_W = 42.3
MOTOR_BODY = 23.0       # 17HS4023 on the rear label; the side photo measures 23.7-24.3
PLATE_LIP = 2.0         # mesh: the motor rests on the four corner webs, 2 mm thick
MOTOR_Z = PLATE_Z + PLATE_LIP
MOTOR_FACE_Z = MOTOR_Z + MOTOR_BODY
PILOT_D, PILOT_H = 22.0, 2.0
SHAFT_D, SHAFT_FLAT, SHAFT_L = 5.0, 4.5, 21.0   # spec: "ø5 x 21 mm, D-shaped to 4.5 mm"
SHAFT_FLAT_Z = 3.6         # photo 12: the flat starts 1.6 mm above the pilot ring
# mesh: the bore's flat faces the arm's tip, so the shaft's flat does too
MOTOR_PLUG = {"ways": 6, "pitch": 2.0, "used": (1, 3, 4, 6), "reach": 7.7, "wire_z": 5.1}     # photo: PH-style plug, 16 mm wide, 4 wires
MOTOR_HOLES = 31.0
# photos 0291 and 0293, scaled by the 42.3 mm body and the 31 mm screw pattern: heights from the rear face
MOTOR_CHAMFER = 3.85
MOTOR_LAM = {"half": 13.6, "z0": 8.3, "z1": 15.4, "corner_z0": 10.2, "corner_z1": 13.5, "chamfer": 7.5}
MOTOR_REAR = {"well_d": 6.0, "screw_d": 4.7, "bore_d": 9.1, "race_d": 7.9, "shaft_d": 4.1}
HEATSINK = (40.0, 40.0, 11.0)   # spec: NEMA17 pattern; photo: black, cross-cut into flat pins
HEATSINK_ROT = math.pi / 4      # mesh: the bracket's opening is a 40.2 mm square turned 45 degrees

# --- arm (mesh) --------------------------------------------------------------
# From the URDF's base_to_arm. The shaft tip is then 13.9 mm into the 16 mm bore,
# so nothing stops the arm at this height: it is a push fit set by eye, 3 mm clear
# of the lid. Not visible in any photo.
ARM_Z = 75.0
ARM_BORE_DEPTH = 16.0
ARM_ZERO = -math.pi / 2         # points away from the lid's wire boss
AXIS_Z = 14.0                   # pivot axis above the arm's underside
BEARING = {"od": 22.0, "id": 8.0, "w": 7.0, "x0": 52.0}   # spec; x0 = shoulder (mesh)
SENSOR_SLOT = (46.12, 47.88)    # mesh
AS5600 = {"w": 23.0, "h": 23.0, "t": 1.6}
AS5600_X = 47.0
CHIP_H = 1.75                   # spec: SOIC-8

# --- pendulum (mesh) ---------------------------------------------------------
PEND_X = 65.0                   # cone meets the bearing's outer face at mesh y = 6
PEND_BOSS_D = 8.1
PEND_CONE_END = 6.0
MAGNET = {"d": 4.0, "h": 2.0, "seat_y": 12.5}
COIN = {"d": 25.91, "h": 2.03, "z": 64.0}                  # spec: UK 2p

# --- panel parts -------------------------------------------------------------
JACK = {"flange_d": 9.8, "flange_t": 3.0, "thread_d": 7.8, "flat": 6.7, "nut_af": 11.0, "nut_t": 2.4,
        "seat_y": 40.6, "boss_y": 38.6}
SWITCH = {"bezel_d": 23.2, "bezel_t": 2.4, "body_d": 19.8, "body_l": 13.5, "rocker_d": 15.8,
          "blade": (4.75, .8, 7.15), "blade_x": 1.0, "blade_z": (5.4, -1.3)}       # photos: both blades lie flat, one above the other

FEET = [(-35.0, -35.0), (-35.0, 35.0), (35.0, -35.0), (35.0, 35.0)]   # mesh recesses, 9 x 9 x 1

# --- netlist: every joint on the board ---------------------------------------
# seen: True = both ends read from the photos; False = it passes under a module,
# so the net is known (diagram, docs, where it goes in and out) but the exact
# hole under the module is inferred.
# `via` is a route in board coordinates: (column position, row, height above the
# board) with A = 0 ... N = 13, fractions between holes.
WIRES = [
    dict(id="vmot", net="+12 V", a="A3", b="E3", colour="red", seen=True, via=[(.7, 3, .9), (3.3, 3, .9)]),
    dict(id="gnd-link", net="GND", a="F3", b="L3", colour="blue", seen=True,
         via=[(5.0, 2.35, 1.3), (5.7, 1.75, .8), (7, 1.45, .7), (9, 1.35, .7), (10.2, 1.6, .7), (10.9, 2.2, 1.0)]),
    dict(id="v5-driver", net="5 V", a="K3", b="I19", colour="red", seen=False,
         via=[(10.3, 2.3, 1.7), (11.2, 2.45, 1.8), (12.0, 3.3, 1.5), (12.35, 5.2, .9), (12.45, 8, .8), (12.3, 11, .8), (11.7, 14, .8), (10, 17, .8), (8.8, 18.3, 1.2)]),
    dict(id="vin", net="+12 V", a="A8", b="L19", colour="red", seen=False,
         via=[(.7, 8, .9), (3, 7.9, .8), (5, 7.2, .8), (8, 6.1, .8), (10.5, 5.6, .8), (11.7, 6.2, .8), (12.15, 7.8, 1.9), (12.0, 11, 1.9), (11.6, 14, 1.2), (11.4, 17, .8)]),
    dict(id="gnd-nano", net="GND", a="L5", b="K19", colour="black", seen=False,
         via=[(11.9, 5.2, .9), (12.9, 6.3, .7), (13.1, 9, .7), (12.9, 12, .7), (12.0, 15.5, .8), (10.7, 17.6, .8)]),
    dict(id="v5-mode", net="5 V", a="I18", b="F10", colour="red", seen=False,
         via=[(9.3, 17.0, .8), (10.7, 15, .8), (11.1, 13.2, .8), (10.2, 11.9, 1.0), (8.7, 11.0, 1.5), (7.0, 10.45, 1.6), (5.8, 10.1, 1.2)]),
    dict(id="step", net="STEP", a="A13", b="K10", colour="yellow", seen=True, via=[(.8, 12.75, .8), (4, 11.85, .7), (7.5, 10.9, .7), (9.3, 10.3, .8)]),
    dict(id="enable", net="ENABLE", a="E13", b="E10", colour="yellow", seen=True, via=[(3.95, 12.6, 1.9), (3.75, 11.6, 2.5), (3.85, 10.5, 1.9)]),
    dict(id="dir", net="DIR", a="H13", b="L10", colour="green", seen=True, via=[(7.6, 12.7, .8), (9, 11.9, .7), (10.4, 10.9, .7), (11, 10.3, .8)]),
]
HOOKUP_OD, POWER_OD, THIN_OD, LOOM_OD = 1.15, 2.6, 1.2, .62       # photo
# Bridges of solder between neighbouring holes that complete each net.
BRIDGES = [("E3", "E4"), ("F3", "F4"), ("K3", "K4"), ("L3", "L4"), ("G3", "G4"), ("H3", "H4"), ("I3", "I4"), ("J3", "J4"),
           ("A3", "A4"), ("A4", "A5"), ("A5", "A6"), ("A6", "A7"), ("A7", "A8"), ("C4", "C5"), ("C5", "C6"), ("C6", "C7"),
           ("A13", "A14"), ("E13", "E14"), ("H13", "H14"), ("E10", "E9"), ("K10", "K9"), ("L10", "L9"), ("F10", "F9"), ("L5", "L4"),
           ("E19", "E20"), ("F19", "F20"), ("J18", "I18"), ("I18", "I19"), ("I19", "I20"), ("K19", "K20"), ("K18", "K19"), ("L19", "L20")]
# The step-size pins sit under the driver, so no photo shows them. These follow
# electronics.md (1/32 on either board), not the wiring diagrams, which differ.
BRIDGES_DRV8825 = [("F10", "G10"), ("G10", "H10"), ("G10", "G9"), ("H10", "H9"), ("I9", "J9")]   # M0 = M1 = M2 = 5 V; RESET-SLEEP
BRIDGES_TMC2209 = []                                                                              # MS1 = 5 V, MS2 open (pulled low); no RESET-SLEEP bridge
JACK_LEADS = {"GND": ["C7", "K20", "K19"], "+12 V": ["A6"]}       # leads from the jack (the 12 V one through the switch)
ENCODER = {"SDA": ("E19", "white"), "SCL": ("F19", "yellow"), "VCC": ("J18", "red"), "GND": ("K18", "black")}
# The motor cable is a ribbon of four, 1 m long. Its own order (photo) is red, blue,
# green, black, and the two coils are the neighbouring pairs. No photo shows which way
# round the plug sits on the header; the wrong way round makes the motor turn backwards.
RIBBON = ["red", "blue", "green", "black"]
COILS = dict(zip(("G3", "H3", "I3", "J3"), RIBBON))
MOTOR_PLUG_ORDER = ["red", "black", "blue", "green"]               # photo, from the USB side
PINS = {"dir": "D2", "step": "D9", "enable": "D5", "sda": "A4", "scl": "A5"}
