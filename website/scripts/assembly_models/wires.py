"""The wiring: every conductor as a swept tube between real holes and terminals.

`plan` draws the routes through points measured on the photos, `relax.settle`
moves them clear of each other and of the parts, and `build` sweeps the result.
"""
from __future__ import annotations

import hashlib
import math
from math import pi

import bpy
import numpy as np
from mathutils import Matrix, Vector

import dims as D
from lib import HERE, V, box, cyl, frames, join, lathe, mat, plate, smooth_path, tube
from relax import Run, arc, settle
from parts import arm_frame, dome, solder, tin, ENC_SOCKET_H

RIBBON_COL = {"red": "#c4222b", "blue": "#1c2c66", "green": "#0f5f55", "black": "#141416"}     # photo: the motor cable
PALETTE = {"red": "#d8301f", "yellow": "#e0a514", "blue": "#1d2390", "green": "#0b5b3c", "black": "#151516", "white": "#e8e6df"}
POWER_RED = "#931c1c"


def pvc(c, power=False):
    return mat(f"pvc_{c}{'_p' if power else ''}", POWER_RED if power and c == "red" else PALETTE[c], .36, coat=.18, coat_rough=.3, sss=.12, sss_scale=.6, bump=(.5, .008))


def bp(col, row, h):
    """Board coordinates (column position, row, height) to world."""
    return V((D.BOARD_C[0] + 9.5 * D.PITCH - D.PITCH * (row - 1), D.BOARD_C[1] + 6.5 * D.PITCH - D.PITCH * col, D.BOARD_TOP + h))


def joint(addr, r=.95, h=.7):
    x, y, z = D.hole(addr)
    return dome(x, y, z + .01, r, h)


def taper(name, path, stops, material, sides=20):
    """Sleeve whose radius follows (arc fraction, radius) stops."""
    def r(t, _):
        for (t0, r0), (t1, r1) in zip(stops, stops[1:]):
            if t <= t1:
                k = (t - t0) / max(1e-6, t1 - t0)
                k = k * k * (3 - 2 * k)
                return r0 + (r1 - r0) * k
        return stops[-1][1]
    return tube(name, path, r, material, sides)


def cut(path, a, b):
    """Portion of a path between arc lengths a and b (negative = from the end)."""
    L = lengths(path)
    T = L[-1]
    a, b = a if a >= 0 else T + a, b if b > 0 else T + b
    return [p for p, l in zip(path, L) if a <= l <= b]


SPADE_L, SLEEVE_L = 10.5, 17.0            # from the front of a spade to where its wire ends, and to the end of its sleeve


def spade(end, direction):
    """Crimped 4.8 mm female spade in its clear sleeve, pushed over a flat blade. `end` = its open front at the switch.

    Local axes: z along the wire, x up, y across. The blade lies in the middle of the front part."""
    brass = mat("spade_tin", "#d2cfc6", .22, 1.0)
    # soft PVC: pale walls, mostly see-through
    m = mat("sleeve_clear", "#f3f7f9", .20, trans=.93, ior=1.22, sss=.0)
    # a flat floor under the blade, both edges rolled over it, their lips pressing on it from above (photo)
    q = .75
    side = [(-.64, 0), (-.64, 1.95), *((-.64 + q - q * math.cos(t), 1.95 + .85 * math.sin(t)) for t in (pi / 12 * i for i in range(1, 13))), (.80, 1.5), (.62, 1.0), (.66, .55), (.92, .32)]
    mid = [(x, -y) for x, y in reversed(side)] + side[1:]
    wall_ = []
    for s_ in (.19, -.19):
        row = []
        for i, (x, y) in enumerate(mid):
            (x0, y0), (x1, y1) = mid[max(0, i - 1)], mid[min(len(mid) - 1, i + 1)]
            n = math.hypot(x1 - x0, y1 - y0)
            row.append((x - s_ * (y1 - y0) / n, y + s_ * (x1 - x0) / n))
        wall_ += row if s_ > 0 else row[::-1]
    p = [plate("s1", wall_, [], 0, 6.5, brass)]
    p += [plate("s5", [(-1.9, 0), (1.9, 0), (1.15, 1.6), (1.15, 2.6), (-1.15, 2.6), (-1.15, 1.6)], [], -.19, .19, brass),
          cyl("s7", 1.45, 2.3, (0, 0, 9.6), brass, seg=24, ch=.3), cyl("s6", 1.0, 1.9, (0, 0, 11.4), mat("copper_wire", "#c07a4e", .4, 1.0), seg=20),
          cyl("s8", 1.68, 2.0, (0, 0, 13.6), brass, seg=24, ch=.25)]
    # the neck runs from the floor of the front part up into the crimp
    p[1].data.transform(Matrix.Translation((-.64, 0, 6.4)) @ Matrix(((0, 0, 1, 0), (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 0, 1))))
    prof = [(3.55, 0), (3.6, 5.8), (3.35, 7.4), (2.45, 9.6), (2.2, 11.2), (2.25, 15.4), (2.45, SLEEVE_L), (2.25, SLEEVE_L), (2.05, 15.4), (2.0, 11.2), (2.25, 9.8), (3.15, 7.6), (3.4, 5.8), (3.35, 0), (3.55, 0)]
    sl = lathe("sleeve", prof, m, 40)
    for v in sl.data.vertices:                       # oval round the front part, round at the wire
        k = min(1, max(0, (9.0 - v.co.z) / 3.5))
        v.co.x = v.co.x * (1 - .49 * k) + .12 * k
    o = join("spade", p)
    up = V((0, 0, 1)) - direction * direction.z
    up.normalize()
    M = Matrix.Translation(end) @ Matrix((up, direction.cross(up), direction)).transposed().to_4x4()
    o.data.transform(M); sl.data.transform(M)
    return o, sl


SHRINK_L = 8.6            # the black heat shrink at the jack
BUNDLE = .71              # from the middle of three thin leads that lie side by side to each of them
BOARD_ENDS = ("protoboard", "solder-side", "header-coil", "driver-socket-motor", "driver-socket-logic", "nano-socket-a", "nano-socket-d")


def lengths(path):
    L = [0.0]
    for p, q in zip(path, path[1:]):
        L.append(L[-1] + (q - p).length)
    return L


def radius_along(path, stops):
    """One radius per point from (arc length mm, radius) stops."""
    return np.interp(lengths(path), [a for a, _ in stops], [b for _, b in stops])


def in_row(k, many, near, curl):
    """Place of wire k in a row that is rolled up by the angle `curl` from one wire to the next; neighbours stay `near` apart."""
    a = (k - (many - 1) / 2) * curl
    if curl < 1e-3:
        return (k - (many - 1) / 2) * near, 0.0
    r = near / 2 / math.sin(curl / 2)
    return r * math.sin(a), r * (sum(math.cos((i - (many - 1) / 2) * curl) for i in range(many)) / many - math.cos(a))


def plan(arm=0.0):
    """Every route as drawn: {id: Run}."""
    W = {}

    # --- hookup wire on the board ---------------------------------------------------------------
    for w in D.WIRES:
        a, b = V(D.hole(w["a"])), V(D.hole(w["b"]))
        pts = [a + V((0, 0, -.8)), a + V((0, 0, .35)), *(bp(*q) for q in w["via"]), b + V((0, 0, .35)), b + V((0, 0, -.8))]
        W[w["id"]] = Run(smooth_path(pts, .4), D.HOOKUP_OD / 2, (1.9, 1.9), BOARD_ENDS, 3.0)

    # --- power: jack (+) -> switch -> A6, the thick loop ------------------------------------------
    jx, jz = D.BACK_PANEL["jack"]
    up_b, lo_b, d1, d2 = spade_ends()
    e1, e2 = up_b + d1 * 19.0, lo_b + d2 * 19.0
    # fitted to the photos' overhead and oblique views together (0.5 mm mean), held under the motor's heat sink
    red = smooth_path([V((jx + 2.6, 32.6, jz)), V((-1.5, 29.6, 26.6)), V((-1.8, 25, 28.4)), V((-3.7, 19.7, 28.7)), V((-6.0, 13.5, 29.7)), V((-7.4, 6.5, 31.0)), V((-7.0, -1, 31.8)), V((-4.6, -8.5, 32.0)), V((.5, -14.2, 32.0)),
                       V((7.5, -17, 31.0)), V((14.3, -17.3, 28.9)), V((20.3, -14.3, 26.8)), V((23.0, -8.0, 25.2)), V((23.0, .5, 24.0)), e2, e2 - d2 * (19.0 - SPADE_L)], .7)
    ends = ("jack", "jack-nut", "switch", "sleeve-in", "sleeve-switched", "spade-in", "spade-switched")
    W["power-in"] = Run(red, radius_along(red, [(0, 1.2), (3.2, 1.4), (3.8, 1.72), (15.7, 1.72), (16.3, 1.3)]), (4.0, 8.0), ends, 9.0)
    a6 = V(D.hole("A6"))
    blk = smooth_path([a6 + V((0, 0, -.6)), a6 + V((0, 0, 1.2)), V((2.4, 28.9, 16.5)), V((.6, 25, 23.0)), V((-2.9, 18.0, 28.6)), V((-4.9, 11.0, 31.2)), V((-4.7, 2, 32.1)), V((-2.4, -6, 32.3)), V((3.4, -12.0, 32.3)), V((10.6, -14, 31.9)),
                       V((17.4, -12.3, 31.3)), V((21.6, -7.5, 31.2)), V((22.4, 1.5, 30.8)), e1, e1 - d1 * (19.0 - SPADE_L)], .7)
    W["power-switched"] = Run(blk, radius_along(blk, [(0, .95), (2.0, .95), (2.4, 1.3)]), (2.6, 8.0), (*ends, "protoboard", "solder-side"), 9.0)

    # --- ground: three thin leads, soldered to the jack (-) together and held by one black heat shrink ---------------
    gp = smooth_path([V((jx - 2.6, 32.6, jz)), V((-7.2, 28.3, 24.7)), V((-7.85, 24.0, 23.3)), V((-8.2, 20.5, 22.0))], .5)
    W["shrink-minus"] = Run(cut(gp, 0, SHRINK_L), 1.47, (99, 99), ("jack",), 4.7, free=False)          # it covers the contact too
    c7 = V(D.hole("C7"))
    rest_ = {"gnd-board": [V((-8.3, 18.6, 20.6)), V((-7.9, 18.2, 18.0)), V((-6.9, 20.0, 15.6)), V((-4.6, 22.8, 14.0)), V((-1.8, 24.5, 13.2)), c7 + V((0, 0, .6)), c7 + V((0, 0, -.3))]}
    # two of them run over the board's front edge and are soldered from below (photo)
    for n_, end, off in (("gnd-loop-1", "K20", 1.0), ("gnd-loop-2", "K19", 0.0)):
        e = V(D.hole(end))
        rest_[n_] = [V((-8.4 - .6 * off, 14.5, 20.4)), V((-9.4 - 1.3 * off, 5, 18.4)), V((-10.6 - 1.4 * off, -2, 16.4)), V((-13.9 - 1.2 * off, -7.8 - .8 * off, 14.0)), V((-18.5 - 1.4 * off, -10.4 - 1.3 * off, 11.2)),
                     V((-22.6 - 1.8 * off, -8.9 - .9 * off, 8.6)), V((-25.0 - 2.4 * off, -4.5, 7.6)), V((e.x + .5, e.y - 2.6, 7.0)), V((e.x, e.y, D.BOARD_Z - .3))]
    for k, (n_, more) in enumerate(rest_.items()):
        turn, bundle = 2 * pi * k / 3 + .5, []
        for p, (t, nn, b), l in zip(gp, frames(gp), lengths(gp)):          # side by side in a triangle; bare and close at the jack
            u = V((1, 0, 0)) - t * t.x
            u.normalize()
            bundle.append(p + (u * math.cos(turn) + t.cross(u) * math.sin(turn)) * BUNDLE * min(1, max(.5, l / 2.5)))
        W[n_] = Run(smooth_path([*bundle[::6], *more], .5), D.THIN_OD / 2, (11.5, 1.2), ("protoboard", "nano-socket-a", "solder-side", "jack"), 4.0, mates=("shrink-minus",))

    # --- encoder loom ---------------------------------------------------------------------------
    names = ["VCC", "GND", "SCL", "SDA"]
    A = arm_frame(arm)
    a_ = lambda x, y, z: A @ V((x, y, z))
    slot = [(-13, 0), (-10, 0), (-7.5, -.4), (-6, -1.75), (-4.5, -3.9), (-2.5, -5.45), (0, -6), (2.5, -5.45), (4.5, -3.9), (6, -1.75), (7.5, -.4), (10, 0), (16, 0), (23, 0), (29.5, 0)]
    lx, ly = D.LID_BOSS
    # The spare length stands up in a loop as tall as the arm, so the arm can turn both ways.
    # It comes up through the notched post on the lid. IMG_8345 shows it in the slot beside the post;
    # the rig's owner says that is wrong, so do not match that photo here.
    # Inside, measured on the bay photo: under the Nano's edge beside REF, then up the back corner.
    rise = [V((-27.4, 21.5, 13.2)), V((-29.2, 27.0, 13.6)), V((-32.6, 32.4, 15.2)), V((-35.2, 35.2, 18.4)), V((-36.2, 34.6, 23)), V((-36.5, 34.6, 26.5)), V((-36.5, 35.8, 30)), V((-36.5, 37.2, 35)),
            V((-36.5, 37.4, 41)), V((-36.2, 36.8, 47)), V((-35.2, 35.6, 53)), V((-30.0, 34.2, 58.5)), V((-20.0, 32.6, 62.0)), V((-11.5, 30.8, 64.0))]
    inside = [*rise, V((-4.5, 29.0, 65.5)), V((lx, ly, 69.5)), V((lx, ly, 74.0)), V((lx, ly, 80.0)), V((lx, ly - .1, 86)), V((lx, ly - .3, 93)), V((lx, ly - 1.4, 99))]
    up = [a_(-19.2, 0, 21), a_(-19.0, 0, 15), a_(-18.8, 0, 10.5), a_(-17.4, 0, 7.0), a_(-15.4, 0, 3.4)]
    top = inside[-1].lerp(up[0], .5)
    top.z = 104.0
    hub = [a_(x, y, 2.2) for x, y in slot]
    center = smooth_path([*inside, top, *up, *hub], .5)
    L = lengths(center)
    # arc length at which the loom flattens into the 1 mm channel
    s_in = L[min(range(len(center)), key=lambda i: (center[i] - hub[0]).length)]
    pitch, near = 12.0, D.LOOM_OD + .03
    runs = {n: [] for n in names}
    # Four twisted wires are a row curled up by a quarter turn from one to the next. Before the channel the row stops
    # turning and unrolls, so the wires stay side by side all the way; photo: red lowest in the channel, then black.
    Fr = frames(center)
    level = [math.atan2(b.z, nn.z) for _, nn, b in Fr]                  # the direction of "up" across the loom
    i0 = next(i for i, l in enumerate(L) if l > s_in - 9)
    for i, (p, (t, nn, b)) in enumerate(zip(center, Fr)):
        a = level[i] if i >= i0 else level[i0] + 2 * pi * (L[i] - L[i0]) / pitch
        k = min(1, max(0, (L[i] - (s_in - 9)) / 8))
        curl = pi / 2 * (1 - k * k * (3 - 2 * k))
        for j, n_ in enumerate(names):
            u, v = in_row(j, 4, near, curl)
            runs[n_].append(p + nn * (u * math.cos(a) - v * math.sin(a)) + b * (u * math.sin(a) + v * math.cos(a)))
    slack = {"VCC": [(33, .9, 3.6), (36.5, 1.0, 6.2), (39.6, 3.2, 8.6), (39.8, 4.7, 9.9), (36.5, 5.4, 10.9)],
             "GND": [(33, 0, 4.0), (37, -.7, 8.0), (40.6, .6, 12.5), (40.8, 2.8, 15.2), (37, 5.0, 16.3)],
             "SCL": [(33, .2, 4.4), (37, -1.0, 8.0), (40.4, -1.6, 10.8), (40.4, -3.6, 12.0), (36.5, -5.2, 12.5)],
             "SDA": [(33, -.9, 4.8), (36.5, -2.0, 8.6), (39.8, -2.0, 13.0), (39.8, -3.9, 15.0), (36.5, -5.5, 15.4)]}
    for n_ in names:
        h, st = V(D.hole(D.ENCODER[n_][0])), runs[n_][0]
        x, y, z = enc_end(n_)
        start = smooth_path([h + V((0, 0, .3)), h + V((-.2, .3, 1.5)), h.lerp(st, .5) + V((0, 0, 1.6)), st, runs[n_][3]], .5)[:-4]
        end = smooth_path([runs[n_][-4], runs[n_][-1], *[a_(*q) for q in slack[n_]], a_(x, y, z)], .5)[4:]
        W[f"enc-{n_.lower()}"] = Run(start + runs[n_] + end, D.LOOM_OD / 2, (1.2, 1.0), ("protoboard", "solder-side", "encoder-socket-power", "encoder-socket-i2c"), 3.5)

    # --- motor cable: four wires leave the plug, close up into a ribbon, run round the front corner
    # and into a tied hank of the spare length on the floor in front of the board (photo) ---------------
    from parts import COIL_X
    out_x = -(D.MOTOR_W / 2 + D.MOTOR_PLUG["reach"])
    hole = coil_holes()
    hx, hy = coil_centre()
    # centreline of the ribbon: (point, direction its width points to, from red to black); measured on
    # the photo down to where it slips under the bracket's arm. Red is on the outside of the turn.
    dn = V((0, 0, -1))
    rib = [(V((-36.7, -22.3, 45.4)), V((.93, .25, -.25))), (V((-35.2, -28.0, 44.7)), V((.88, .42, -.2))), (V((-33.6, -33.0, 43.6)), V((.75, .65, -.2))), (V((-30.4, -36.4, 42.3)), V((.1, .98, -.2))),
           (V((-26.6, -34.6, 41.2)), V((-.85, .5, -.2))), (V((-29.4, -31.4, 40.6)), V((-.88, -.45, -.1))), (V((-33.2, -25.7, 39.8)), V((-.92, -.35, -.15))), (V((-35.6, -20.6, 38.9)), V((-.9, -.1, -.45))), (V((-35.0, -15.6, 37.6)), V((-.5, .2, -.85))), (V((-29.0, -14.6, 35.6)), dn)]
    # The spare length is wound as three nested coils, inner down, middle up, outer down, so no lap has
    # to cross another; it leaves from the outside at the bottom.
    cx, cy = HANK
    a0, per, n_ = .70 * pi, HANK_LAPS / 3, 34

    def waist(a, inset):
        """The hank's outline from above: a loop drawn in by the tie, `inset` mm inside the outermost."""
        def q(t):
            c_, s_ = math.cos(t), math.sin(t)
            x = 28.6 * math.copysign(abs(c_) ** .8, c_)
            return V((x, (11.4 - 1.2 * math.tanh(x / 12)) * s_ * (.60 + .40 * abs(c_) ** 1.5), 0))
        t = (q(a + .02) - q(a - .02)).normalized()
        return q(a) + V((-t.y, t.x, 0)) * inset

    ramp = lambda v: min(1, max(0, v)) ** 2 * (3 - 2 * min(1, max(0, v)))
    for j in range(1, int((HANK_LAPS - .20) * n_) + 1):
        f = j / n_
        a = a0 - 2 * pi * f
        ring = ramp((f - per + .15) / .3) + ramp((f - 2 * per + .15) / .3)            # 0 inner, 1 middle, 2 outer
        k = (f / per) % 2
        down = .5 - .5 * math.cos(pi * ((1 - abs(1 - k)) * .88 + .06))                # 0 at the top, 1 on the floor
        down = .35 * down + .65 * (1 - abs(1 - k))
        p = waist(a, 1.42 * (2 - ring))
        x, z = cx + p.x, 25.3 - 18.1 * down
        lift = max(0, (-x - 8) / 26) ** 1.3 * (11.0 - 8.0 * down)     # the end near the plug rides up beside the heat sink
        lift += 5.0 * (1 - ramp(f / .55))                             # the first turn comes down gently: a ribbon does not bend edgeways
        rib.append((V((x, cy + p.y + .3 * math.sin(1.9 * a + 2.6 * int(f)), z + lift + .2 * math.sin(2.3 * a + 1.7 * int(f)))), dn + V((0, .12 * math.sin(1.7 * a), 0))))
    # up at the front right, over the power loop (there are 2.6 mm between it and the heat sink), down into the header
    rib += [(V((25.5, -16.2, 9.0)), dn), (V((35.0, -10.5, 13.5)), V((0, .5, -.86))), (V((37.0, -4.0, 21.5)), V((0, .85, -.5))), (V((33.5, 2.5, 29.8)), V((.2, .95, -.1))),
            (V((27.0, 6.2, 33.2)), V((.35, .94, 0))), (V((19.5, 9.0, 33.4)), V((.2, .98, 0))), (V((hx + 3.4, hy, 32.4)), V((0, 1, 0))), (V((hx, hy, 29.8)), V((0, 1, 0)))]
    if hole["black"].y < hole["red"].y:             # keep red over its own pin
        rib = rib[:-5] + [(p_, V((u_.x, -u_.y, u_.z))) for p_, u_ in rib[-5:]]
    c = [p_ for p_, _ in rib]                       # the width lies square to the run, or the ribbon would pinch on the slopes
    way = [(b - a).normalized() for a, b in zip([c[0], *c], [*c[1:], c[-1]])]
    rib = [(p_, (u_ - t * u_.dot(t)).normalized()) for (p_, u_), t in zip(rib, way)]
    # the four loose wires between the plug and the ribbon, each read off the photo; green rides on top
    # and all four clear the top of the bracket's clip on the wall (z 48.9, out to y = -15.2)
    loose = {"red": [(-35.3, -.2, 50.0), (-38.7, -4.4, 50.1), (-40.2, -9.0, 50.3), (-40.3, -13.5, 50.2), (-39.6, -17.8, 48.4)],
             "black": [(-35.3, -2.2, 50.9), (-37.4, -5.7, 51.0), (-38.0, -10.3, 50.6), (-37.5, -15.4, 50.0)],
             "green": [(-34.0, -3.4, 51.6), (-37.6, -5.0, 52.2), (-39.6, -8.3, 52.2), (-39.5, -11.9, 51.6), (-38.0, -16.0, 49.6)],
             "blue": [(-35.3, -2.9, 49.6), (-38.9, -5.4, 49.7), (-40.7, -9.0, 50.4), (-40.7, -13.2, 50.8), (-40.2, -16.4, 50.1), (-39.2, -19.0, 47.6)]}
    count = [max(3, int((b[0] - a[0]).length / .5)) for a, b in zip(rib, rib[1:])]        # the same steps along all four, so neighbours stay paired
    w_ = RIBBON_OD + .02
    prev = None
    for i, c in enumerate(D.RIBBON):
        y0, z0 = COIL_X[D.MOTOR_PLUG_ORDER.index(c)], D.MOTOR_Z + D.MOTOR_PLUG["wire_z"]
        lead = [V((out_x + 2.2, y0, z0)), V((out_x - .6, y0, z0)), *(V(p_) for p_ in loose[c])]
        flat = [p_ + u_.normalized() * (i - 1.5) * w_ for p_, u_ in rib]
        pts = [*lead, *flat, V((hole[c].x, hole[c].y, 28.4)), V((hole[c].x, hole[c].y, 25.0))]
        n = [max(3, int((b - a).length / .5)) for a, b in zip(pts, pts[1:])]
        n[len(lead):len(lead) + len(count)] = count
        first = sum(n[:len(lead)])
        r = Run(smooth_path(pts, .8, counts=n), RIBBON_OD / 2, (3.2, 3.6), ("motor-plug", "motor", "coil-plug"), 5.0, hold=.006)
        r.bond = (f"coil-{D.RIBBON[i - 1]}", first, prev, w_) if i else None
        r.first = first
        r.hank = (first + sum(count[:10]), first + sum(count[:len(rib) - 9]))          # where the tied part begins and ends
        W[f"coil-{c}"], prev = r, first
    return W


RIBBON_OD = 1.25
HANK, HANK_LAPS = (-5.5, -26.4), 6.4      # centre of the tied spare length; laps that make the cable 1 m long and end at the back right


def coil_holes():
    return {c: V(D.hole(a)) for a, c in D.COILS.items()}


def coil_centre():
    h = coil_holes().values()
    return sum(q.x for q in h) / 4, sum(q.y for q in h) / 4


def spade_ends():
    """Where the front of each spade sits, pushed home on its blade, and the way it points."""
    sx, sz = D.BACK_PANEL["switch"]
    S = D.SWITCH
    up, lo = (V((sx + S["blade_x"], D.WALL_OUT - S["body_l"] - 1.65, sz + z)) for z in S["blade_z"])
    return up, lo, V((0, -1, 0)), V((0, -1, 0))


def enc_end(n):
    """Where a loom wire is soldered to its strip, in the arm's frame."""
    tip = D.AS5600_X - D.AS5600["t"] / 2 - D.SPACER_H - ENC_SOCKET_H - 2.2
    return tip + 1.0, {"VCC": 6.85, "GND": 6.85, "SCL": -6.85, "SDA": -6.85}[n], {"VCC": D.AXIS_Z - 2.54, "GND": D.AXIS_Z + 2.54, "SCL": D.AXIS_Z - 1.27, "SDA": D.AXIS_Z + 1.27}[n]


def fixed(driver="drv8825"):
    """The wiring's own hard pieces: terminals, the header plug and the solder side."""
    W = {}
    up_b, lo_b, d1, d2 = spade_ends()
    W["spade-switched"], W["sleeve-switched"] = spade(up_b, d1)            # as built: live +12 V in black, so the guide labels it
    W["spade-in"], W["sleeve-in"] = spade(lo_b, d2)
    W["coil-plug"] = box("dupont", (2.5, 10.2, 14.0), (*coil_centre(), D.BOARD_TOP + D.SPACER_H + 7.1), mat("dupont", "#161618", .45, bump=(.3, .005)), .2, 2)
    p, pins = [], set()
    for a, b in D.BRIDGES + (D.BRIDGES_DRV8825 if driver == "drv8825" else D.BRIDGES_TMC2209):    # solder run along the board between joined holes
        p_, q = V(D.hole(a)), V(D.hole(b))
        p.append(tube("bridge", [p_.lerp(q, t / 6) + V((0, 0, -D.PCB_T - .15)) for t in range(7)], .6, solder(), 10))
    for r_, cols_ in ((4, "EFGHIJKL"), (9, "EFGHIJKL"), (14, "ABCDEFGH"), (20, "EFGHIJKL"), (3, "GHIJ")):
        for c in cols_:
            x, y, z = D.hole(f"{c}{r_}")
            b = dome(0, 0, 0, .9, 1.0)
            b.data.transform(Matrix.Translation((x, y, D.BOARD_Z)) @ Matrix.Rotation(pi, 4, "X"))
            p.append(b)
            pins.add(f"{c}{r_}")
    for a in sorted({h for pair in D.BRIDGES + (D.BRIDGES_DRV8825 if driver == "drv8825" else D.BRIDGES_TMC2209) for h in pair} - pins):   # and a rounder joint at each wire end
        x, y, z = D.hole(a)
        b = dome(0, 0, 0, .88, .62)
        b.data.transform(Matrix.Translation((x, y, D.BOARD_Z)) @ Matrix.Rotation(pi, 4, "X"))
        p.append(b)
    W["solder-side"] = join("solder-side", p)
    return W


def routes(arm=0.0, log=False):
    """The settled routes: {id: (points, radius)}, clear of either driver. The result is kept, so it is worked out once."""
    runs = plan(arm)
    key = hashlib.sha1((HERE / "relax.py").read_bytes() + (HERE / "parts.py").read_bytes() + (HERE / "dims.py").read_bytes())
    for n, r in runs.items():
        key.update(n.encode() + np.array([tuple(p) for p in r.path]).round(4).tobytes() + repr((np.round(r.r, 4).tolist(), r.pin, r.touch, r.zone, r.bond, r.hold)).encode())
    f = HERE / "_out" / f"routes_{key.hexdigest()[:16]}.npz"
    if not f.exists():
        import parts
        bodies = {**parts.build(arm=arm), **fixed()}
        bodies["driver-tmc2209"] = parts.tmc2209()
        bodies["driver-tmc2209"].matrix_world = parts.driver_place()
        X = settle(runs, bodies, log=log)
        for o in bodies.values():
            bpy.data.objects.remove(o, do_unlink=True)
        f.parent.mkdir(exist_ok=True)
        np.savez_compressed(f, **X)
    X = np.load(f)
    return {n: ([V(p) for p in X[n]], r.r) for n, r in runs.items()}, runs


def hull(pts):
    """Convex hull of 2D points, counter-clockwise."""
    pts = sorted(set(pts))
    def half(ps):
        h = []
        for p in ps:
            while len(h) > 1 and (h[-1][0] - h[-2][0]) * (p[1] - h[-2][1]) - (h[-1][1] - h[-2][1]) * (p[0] - h[-2][0]) <= 0:
                h.pop()
            h.append(p)
        return h[:-1]
    return half(pts) + half(pts[::-1])


def build(arm=0.0, driver="drv8825", log=False):
    paths, _ = routes(arm, log)
    W = fixed(driver)
    P = {n: p for n, (p, _) in paths.items()}
    for w in D.WIRES:
        n, path = w["id"], P[w["id"]]
        W[n] = join(n, [tube(n, cut(path, 1.75, -1.75), D.HOOKUP_OD / 2, pvc(w["colour"])), tube("core", path, .27, tin(), 8), joint(w["a"]), joint(w["b"])])

    red, blk, gp = P["power-in"], P["power-switched"], P["shrink-minus"]
    W["power-in"] = tube("power-in", red, D.POWER_OD / 2, pvc("red", True), 20)
    sh = mat("shrink_red", "#9c1f20", .42, sss=.2, sss_scale=.8, bump=(.8, .02))
    W["shrink-plus"] = join("shrink-plus", [taper("shrink", cut(red, 0, 4.0), [(0, 1.15), (.15, 1.2), (.8, 1.25), (1, 1.6)], sh), taper("shrink", cut(red, 3.2, 15.5), [(0, 1.45), (.12, 1.72), (.95, 1.72), (1, 1.62)], sh)])
    W["power-switched"] = join("power-switched", [tube("sw", cut(blk, 2.2, 0), D.POWER_OD / 2, pvc("black", True), 20), tube("swc", blk[:6], .95, solder(), 12), joint("A6", 1.35, 1.3)])
    shb = mat("shrink_black", "#17171a", .5, bump=(.8, .02))
    W["shrink-minus"] = taper("shrink", gp, [(0, 1.15), (.14, 1.3), (.3, 1.47), (.9, 1.47), (1, 1.42)], shb)
    for n in ("gnd-board", "gnd-loop-1", "gnd-loop-2"):
        W[n] = join(n, [tube(n, P[n], D.THIN_OD / 2, pvc("black")), *([joint("C7")] if n == "gnd-board" else [])])

    A = arm_frame(arm)
    for n, (addr, colour) in D.ENCODER.items():
        bead = lathe("solder", [(0, -1.1), (.45, -.8), (.75, -.2), (.78, .3), (.5, .9), (0, 1.15)], solder(), 16)
        bead.data.transform(A @ Matrix.Translation(enc_end(n)) @ Matrix.Rotation(-pi / 2, 4, "Y"))
        k = f"enc-{n.lower()}"
        W[k] = join(k, [tube(n, P[k], D.LOOM_OD / 2, pvc(colour), 10), joint(addr, .85, .6), bead])

    for c in D.RIBBON:
        W[f"coil-{c}"] = tube(f"coil-{c}", P[f"coil-{c}"], RIBBON_OD / 2, mat(f"ribbon_{c}", RIBBON_COL[c], .32, coat=.25, coat_rough=.25, sss=.08, sss_scale=.5), 12)
    # the tie is pulled round whatever the hank's waist came out as
    waist = [(p.y, p.z) for c in D.RIBBON for p in P[f"coil-{c}"] if abs(p.x - HANK[0]) < 1.0 and p.y < -14 and p.z < 34]
    rt = .75
    ring = []
    for (y, z) in hull([(y + (RIBBON_OD / 2 + rt + .03) * math.cos(t), z + (RIBBON_OD / 2 + rt + .03) * math.sin(t)) for y, z in waist for t in (2 * pi * i / 12 for i in range(12))]):
        ring.append(V((HANK[0], y, z)))
    path = smooth_path([*ring, ring[0]], .8)
    W["coil-tie"] = tube("tie", path, rt, mat("tie", "#b08a5c", .6, sss=.1, sss_scale=.5), 10)
    for k, o in W.items():
        o.name = k
    return W
