"""What lies on the bench besides the rig: soldering iron, its rest, solder and a screwdriver.

The iron and the screwdriver point down: the tip is at the origin, the handle runs up +z.
"""
from __future__ import annotations

import math

from lib import V, box, cyl, join, lathe, mat, smooth_path, tube
from parts import solder


def iron():
    grip = mat("iron_grip", "#1b1c1f", .55, bump=(.6, .02))
    body = mat("iron_body", "#2a2c30", .38, coat=.2, coat_rough=.3)
    steel = mat("iron_steel", "#b9bcc0", .3, 1.0)
    tip = mat("iron_tip", "#8f9296", .42, 1.0)
    p = [lathe("tip", [(0, 0), (.55, .25), (.8, 1.2), (2.3, 9), (2.3, 14), (0, 14)], tip, 32),
         lathe("barrel", [(0, 13), (2.75, 13), (2.75, 34), (4.2, 35), (4.2, 38), (0, 38)], steel, 32),
         lathe("grip", [(0, 37), (6.0, 37), (7.6, 40), (6.9, 47), (6.9, 60), (8.0, 66), (8.0, 72), (0, 72)], grip, 40),
         lathe("body", [(0, 71), (7.7, 71), (8.0, 74), (8.0, 128), (7.0, 131), (0, 131)], body, 40)]
    for i in range(7):
        p.append(lathe("ring", [(6.85, 48 + i * 1.8), (7.3, 48.5 + i * 1.8), (7.3, 49.1 + i * 1.8), (6.85, 49.6 + i * 1.8)], grip, 40))
    p.append(box("screen", (.5, 7.5, 20), (7.9, 0, 96), mat("iron_screen", "#0a0f14", .1, coat=1.0, coat_rough=.05), .2, 2))
    return join("iron", p)


def iron_rest():
    """A weighted foot with a bent wire cradle: the iron lies in it at 24 degrees, tip in the air."""
    steel = mat("iron_steel", "#b9bcc0", .3, 1.0)
    p = [box("foot", (46, 70, 5), (0, 0, 2.5), mat("rest_foot", "#34373c", .5, bump=(.8, .02)), 2.0, 3)]
    for y, h, w, m in ((-24, 20, 8.5, 5), (24, 39.4, 11.4, 6.8)):
        p.append(tube("fork", smooth_path([V((-w, y, 4)), V((-w, y, h - 6)), V((-w - 1, y, h + 4)), V((-w + 1, y, h - 1)), V((-m, y, h - 7)), V((0, y, h - 9)), V((m, y, h - 7)), V((w - 1, y, h - 1)), V((w + 1, y, h + 4)), V((w, y, h - 6)), V((w, y, 4))], .8), 1.2, steel, 12))
    return join("iron-rest", p)


def spool():
    plastic = mat("spool", "#2f6fb0", .4, coat=.2, coat_rough=.3)
    p = [lathe("reel", [(6, 0), (21, 0), (21, 1.6), (11, 1.6), (11, 24.4), (21, 24.4), (21, 26), (6, 26), (6, 0)], plastic, 64)]
    prof = [(11, 1.8)]
    for i in range(24):                                   # the outer turns, side by side
        z = 2.2 + i * .93
        prof += [(17.2, z), (17.62, z + .2), (17.75, z + .46), (17.62, z + .72), (17.2, z + .92)]
    prof += [(11, 24.2)]
    p.append(lathe("wire", prof, solder(), 72, angle=60))
    end = [V((17.7 * math.cos(a), 17.7 * math.sin(a), 13 + 1.0 * a)) for a in (i / 12 for i in range(0, 20))]
    t = (end[-1] - end[-2]).normalized()
    p.append(tube("end", smooth_path([*end, end[-1] + t * 9 + V((3, 2, 1)), end[-1] + t * 22 + V((9, 8, -5))], .8), .45, solder(), 10))
    return join("solder-spool", p)


def screwdriver():
    steel = mat("iron_steel", "#b9bcc0", .3, 1.0)
    grip = mat("driver_grip", "#c8372d", .35, coat=.35, coat_rough=.2)
    dark = mat("driver_cap", "#202226", .5)
    p = [box("blade", (2.2, .45, 3.0), (0, 0, 1.4), steel, .08, 1), cyl("shaft", 1.25, 46, (0, 0, 25.6), steel, seg=24, ch=.2),
         lathe("handle", [(0, 47), (3.2, 47), (4.6, 50), (4.6, 54), (3.7, 58), (4.9, 64), (5.2, 84), (4.4, 87), (0, 87)], grip, 12, angle=20),
         lathe("cap", [(0, 87), (4.2, 87), (4.4, 88), (4.4, 92), (3.4, 93.5), (0, 93.5)], dark, 32)]
    return join("screwdriver", p)


HOLD_Z = 42.0          # height of the axis the board turns about
HALF = 30.0            # half the board's length


def holder():
    """A board holder: the board sits between two jaws and turns over in place. The axis is x, at the origin."""
    alu = mat("holder_alu", "#a9adb2", .36, 1.0)
    dark = mat("rest_foot", "#34373c", .5, bump=(.8, .02))
    p = [box("rail", (2 * HALF + 44, 16, 7), (0, 0, 3.5 - HOLD_Z), alu, 1.0, 2)]
    for s in (-1, 1):
        p += [box("foot", (13, 56, 6), (s * (HALF + 14), 0, 3 - HOLD_Z), dark, 1.6, 3), box("post", (7, 13, HOLD_Z + 1), (s * (HALF + 14), 0, (7 - HOLD_Z + 8) / 2 - .5), alu, .8, 2),
              cyl("knob", 6.5, 8, (s * (HALF + 23.5), 0, 0), dark, axis="x", seg=20, ch=.8), cyl("axle", 2.6, 16, (s * (HALF + 15), 0, 0), mat("iron_steel", "#b9bcc0", .3, 1.0), axis="x", seg=24, ch=.3)]
    return join("holder", p)


def jaw(s):
    """Grips 1.3 mm of the board's short edge. s = -1 left, 1 right."""
    dark = mat("rest_foot", "#34373c", .5, bump=(.8, .02))
    p = [box("back", (4.5, 20, 9), (s * (HALF + 2.6), 0, 0), dark, .8, 2)]
    for z in (-1, 1):
        p.append(box("lip", (3.2, 20, 2.2), (s * (HALF - .1), 0, z * 2.0), dark, .5, 2))
    p.append(cyl("pin", 3.6, 5, (s * (HALF + 7), 0, 0), mat("iron_steel", "#b9bcc0", .3, 1.0), axis="x", seg=24, ch=.3))
    return join("jaw", p)


def build():
    return {"iron": iron(), "iron-rest": iron_rest(), "solder-spool": spool(), "screwdriver": screwdriver(), "holder": holder(), "jaw-left": jaw(-1), "jaw-right": jaw(1)}
