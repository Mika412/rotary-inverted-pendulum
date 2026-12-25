"""The wiring: every conductor as a swept tube between real holes and terminals."""
from __future__ import annotations

import math
from math import pi

import bpy
from mathutils import Matrix, Vector

import dims as D
from lib import V, box, cyl, frames, join, lathe, mat, smooth_path, tube
from parts import arm_frame, dome, solder, tin, ENC_SOCKET_H

RIBBON_COL = {"red": "#c4222b", "blue": "#1c2c66", "green": "#0f5f55", "black": "#141416"}     # photo: the motor cable
PALETTE = {"red": "#d8301f", "yellow": "#e0a514", "blue": "#1d2390", "green": "#0b5b3c", "black": "#151516", "white": "#e8e6df"}
POWER_RED = "#ab181b"


def pvc(c, power=False):
    return mat(f"pvc_{c}{'_p' if power else ''}", POWER_RED if power and c == "red" else PALETTE[c], .36, coat=.18, coat_rough=.3, sss=.12, sss_scale=.6, bump=(.5, .008))


def bp(col, row, h):
    """Board coordinates (column position, row, height) to world."""
    return V((D.BOARD_C[0] + 9.5 * D.PITCH - D.PITCH * (row - 1), D.BOARD_C[1] + 6.5 * D.PITCH - D.PITCH * col, D.BOARD_TOP + h))


def joint(addr, r=.95, h=.7):
    x, y, z = D.hole(addr)
    return dome(x, y, z + .01, r, h)


def board_wire(name, w):
    od, m = D.HOOKUP_OD, pvc(w["colour"])
    a, b = V(D.hole(w["a"])), V(D.hole(w["b"]))
    mid = [bp(*q) for q in w["via"]]
    pts = [a + V((0, 0, -.8)), a + V((0, 0, .35)), *mid, b + V((0, 0, .35)), b + V((0, 0, -.8))]
    path = smooth_path(pts, .4)
    # bare the last bit at each end
    L = [0.0]
    for p, q in zip(path, path[1:]):
        L.append(L[-1] + (q - p).length)
    strip = 1.75
    ins = [p for p, l in zip(path, L) if strip < l < L[-1] - strip]
    return join(name, [tube(name, ins, od / 2, m), tube("core", path, .27, tin(), 8), joint(w["a"]), joint(w["b"])])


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
    L = [0.0]
    for p, q in zip(path, path[1:]):
        L.append(L[-1] + (q - p).length)
    T = L[-1]
    a, b = a if a >= 0 else T + a, b if b > 0 else T + b
    return [p for p, l in zip(path, L) if a <= l <= b]


def spade(end, direction, wire_colour):
    """Crimped 4.8 mm female spade in its clear sleeve. `end` = blade root at the switch."""
    brass = mat("spade_tin", "#d2cfc6", .22, 1.0)
    # soft PVC: pale walls, mostly see-through
    m = mat("sleeve_clear", "#f3f7f9", .20, trans=.93, ior=1.22, sss=.0)
    p = [box("s1", (.4, 5.4, 6.4), (-.75, 0, 3.8), brass, .12, 1)]
    for s in (-1, 1):                                    # the two edges roll over the blade
        arc = [(.95 * math.cos(a), .95 * math.sin(a)) for a in (math.radians(200 + 300 * i / 18) for i in range(19))]
        ring = arc + [(x * .62, y * .62) for x, y in reversed(arc)]
        from lib import plate
        r_ = plate("roll", [(x + .05, (y + 2.35) * s) for x, y in ring][::s], [], .7, 7.0, brass)
        p.append(r_)
    p += [box("s5", (.45, 2.6, 3.2), (-.5, 0, 8.2), brass, .15, 1),
          cyl("s6", 1.2, 1.4, (0, 0, 11.6), mat("copper_wire", "#c07a4e", .4, 1.0), seg=20), cyl("s7", 1.55, 1.9, (0, 0, 10.0), brass, seg=24, ch=.3),
          cyl("s8", 1.7, 1.9, (0, 0, 13.2), brass, seg=24, ch=.25)]
    q = [cyl("ins", D.POWER_OD / 2, 5.2, (0, 0, 14.2), pvc(wire_colour, True), seg=24)]
    prof = [(3.55, 0), (3.6, 5.8), (3.3, 7.4), (2.35, 9.4), (2.2, 11.0), (2.25, 14.8), (2.45, 16.2), (2.25, 16.2), (2.05, 14.8), (2.0, 11.0), (2.15, 9.6), (3.1, 7.6), (3.4, 5.8), (3.35, 0), (3.55, 0)]
    sl = lathe("sleeve", prof, m, 40)
    for v in sl.data.vertices:                       # oval round the terminal, round at the wire
        k = min(1, max(0, (9.0 - v.co.z) / 3.5))
        v.co.x *= 1 - .52 * k
    o = join("spade", [*p, *q])
    M = Matrix.Translation(end) @ direction.to_track_quat("Z", "X").to_matrix().to_4x4()
    o.data.transform(M); sl.data.transform(M)
    return o, sl


def strands(path, offsets, od, names, colours):
    """Sweep n wires round one centreline. offsets(i, t, s) -> (u, v) in the transported frame."""
    fr = frames(path)
    L = [0.0]
    for p, q in zip(path, path[1:]):
        L.append(L[-1] + (q - p).length)
    out = {}
    for i, (nm, c) in enumerate(zip(names, colours)):
        pts = []
        for p, (t, n, b), l in zip(path, fr, L):
            u, v = offsets(i, l / L[-1], l)
            pts.append(p + n * u + b * v)
        out[nm] = pts
    return out


def route(name, pts, od, colour, step=.5, power=False, sides=14):
    return tube(name, smooth_path(pts, step), od / 2, pvc(colour, power), sides)


def build(arm=0.0, driver="drv8825", motor_lift=0.0):          # motor_lift: the motor is held this far above its seat
    W = {}
    for w in D.WIRES:
        W[w["id"]] = board_wire(w["id"], w)

    # --- power: jack (+) -> switch -> A6, the thick loop ------------------------------------
    jx, jz = D.BACK_PANEL["jack"]
    sx, sz = D.BACK_PANEL["switch"]
    back = D.WALL_OUT - D.SWITCH["body_l"] - 1.2
    tabp, tabn = V((jx + 2.6, 32.6, jz)), V((jx - 2.6, 32.6, jz))
    dn = V((.02, -1, -.10)).normalized()
    up_b, lo_b = V((sx, back, sz + 3.7)), V((sx, back, sz - 3.7))
    d1, d2 = V((.10, -1, .02)).normalized(), V((.06, -1, -.05)).normalized()
    e1, e2 = up_b + d1 * 15.5, lo_b + d2 * 15.5
    # fitted to the photos' overhead and oblique views together (0.5 mm mean), held under the motor's heat sink
    red = smooth_path([tabp, V((-1.5, 29.6, 26.6)), V((-1.8, 25, 28.4)), V((-3.7, 19.7, 28.7)), V((-6.0, 13.5, 29.7)), V((-7.4, 6.5, 31.0)), V((-7.0, -1, 31.8)), V((-4.6, -8.5, 32.0)), V((.5, -14.2, 32.0)),
                       V((7.5, -17, 31.0)), V((14.3, -17.3, 28.9)), V((20.3, -14.3, 26.8)), V((23.4, -7.5, 25)), V((24.0, 1, 22.6)), V((22.6, 7.6, 21.0)), e2, e2 - d2 * 1.5], .7)
    W["power-in"] = tube("power-in", red, D.POWER_OD / 2, pvc("red", True), 20)
    sh = mat("shrink_red", "#b5181d", .42, sss=.2, sss_scale=.8, bump=(.8, .02))
    n = lambda a, b: cut(red, a, b)
    W["shrink-plus"] = join("shrink-plus", [taper("shrink", n(0, 4.0), [(0, 1.15), (.15, 1.2), (.8, 1.25), (1, 1.6)], sh), taper("shrink", n(3.2, 15.5), [(0, 1.45), (.12, 1.72), (.95, 1.72), (1, 1.62)], sh)])
    sw_col = "black"                              # as built: live +12 V in black, so the guide labels it
    a6 = V(D.hole("A6"))
    blk = smooth_path([a6 + V((0, 0, -.6)), a6 + V((0, 0, 1.2)), V((2.4, 28.9, 16.5)), V((.6, 25, 23.0)), V((-2.9, 18.0, 28.6)), V((-4.9, 11.0, 31.2)), V((-4.7, 2, 32.1)), V((-2.4, -6, 32.3)), V((3.4, -12.0, 32.3)), V((10.6, -14, 31.9)),
                       V((17.4, -12.3, 31.3)), V((21.8, -7.3, 31.2)), V((23.2, 0, 31.0)), V((22.9, 6.5, 29.9)), e1, e1 - d1 * 1.5], .7)
    W["power-switched"] = join("power-switched", [tube("sw", cut(blk, 2.2, 0), D.POWER_OD / 2, pvc(sw_col, True), 20), tube("swc", blk[:6], .95, solder(), 12), joint("A6", 1.35, 1.3)])
    o, s = spade(up_b, d1, sw_col); W["spade-switched"], W["sleeve-switched"] = o, s
    o, s = spade(lo_b, d2, "red"); W["spade-in"], W["sleeve-in"] = o, s

    # --- ground: jack (-) splits three ways inside black heat shrink --------------------------
    shb = mat("shrink_black", "#17171a", .5, bump=(.8, .02))
    gp = smooth_path([tabn, V((-7.1, 28.3, 24.5)), V((-7.8, 23, 22.8)), V((-7.9, 18.5, 21.4))], .5)
    W["shrink-minus"] = join("shrink-minus", [taper("shrink", cut(gp, 0, 9.2), [(0, 1.05), (.1, 1.12), (.9, 1.12), (1, .95)], shb), taper("shrink", cut(gp, 8.6, 0), [(0, .8), (.15, 1.35), (.9, 1.35), (1, 1.2)], shb)])
    c7 = V(D.hole("C7"))
    W["gnd-board"] = join("gnd-board", [route("g", [V((-7.4, 24.5, 23.2)), V((-5.8, 25.2, 19.5)), V((-2.5, 25.2, 15)), V((-.2, 24.9, 12.6)), c7 + V((0, 0, .4))], D.THIN_OD, "black"), joint("C7")])
    # two thin leads run over the board's front edge and are soldered from below (photo)
    for n_, end, off in (("gnd-loop-1", "K20", 0.0), ("gnd-loop-2", "K19", 1.0)):
        e = V(D.hole(end))
        q = [V((-7.7 - .5 * off, 19.5, 21.6)), V((-8.6 - .6 * off, 13.5, 20.2)), V((-9.4 - 1.3 * off, 5, 18.4)), V((-10.6 - 1.4 * off, -2, 16.4)), V((-13.9 - 1.2 * off, -7.8 - .8 * off, 14.0)), V((-18.5 - 1.4 * off, -10.4 - 1.3 * off, 11.2)),
             V((-22.6 - 1.8 * off, -8.9 - .9 * off, 8.6)), V((-25.0 - 2.4 * off, -4.5, 7.6)), V((e.x + 1.5, e.y - 2.6, 7.4)), V((e.x, e.y, D.BOARD_Z - .3))]
        W[n_] = route(n_, q, D.THIN_OD, "black")

    # --- encoder loom ---------------------------------------------------------------------------
    names = ["VCC", "GND", "SCL", "SDA"]
    cols = [D.ENCODER[n][1] for n in names]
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
    outside = [top, *up]
    hub = [a_(x, y, 2.2) for x, y in slot]
    center = smooth_path([*inside, *outside, *hub], .5)
    L = [0.0]
    for p, q in zip(center, center[1:]):
        L.append(L[-1] + (q - p).length)
    # arc length at which the loom flattens into the 1 mm channel
    i_in = min(range(len(center)), key=lambda i: (center[i] - hub[0]).length)
    s_in = L[i_in]
    fr = frames(center)
    R0, pitch = .72 * D.LOOM_OD, 12.0
    runs = {n: [] for n in names}
    order = {"VCC": -1.5, "GND": -.5, "SCL": .5, "SDA": 1.5}          # photo: red lowest, then black
    for i, (p, (t, nn, b)) in enumerate(zip(center, fr)):
        k = min(1, max(0, (L[i] - (s_in - 5)) / 5))
        k = k * k * (3 - 2 * k)
        for j, n_ in enumerate(names):
            ph = 2 * pi * (j / 4 + L[i] / pitch)
            tw = nn * (R0 * math.cos(ph)) + b * (R0 * math.sin(ph))
            fl = V((0, 0, order[n_] * (D.LOOM_OD + .02)))
            runs[n_].append(p + tw.lerp(fl, k))
    zs = {"VCC": D.AXIS_Z - 2.54, "GND": D.AXIS_Z + 2.54, "SCL": D.AXIS_Z - 1.27, "SDA": D.AXIS_Z + 1.27}
    ys = {"VCC": 6.85, "GND": 6.85, "SCL": -6.85, "SDA": -6.85}
    tip = D.AS5600_X - D.AS5600["t"] / 2 - D.SPACER_H - ENC_SOCKET_H - 2.2
    slack = {"VCC": [(33, .9, 3.6), (36.5, 1.0, 6.2), (39.6, 3.2, 8.6), (39.8, 4.7, 9.9), (36.5, 5.4, 10.9)],
             "GND": [(33, 0, 4.0), (37, -.7, 8.0), (40.6, .6, 12.5), (40.8, 2.8, 15.2), (37, 5.0, 16.3)],
             "SCL": [(33, .2, 4.4), (37, -1.0, 8.0), (40.4, -1.6, 10.8), (40.4, -3.6, 12.0), (36.5, -5.2, 12.5)],
             "SDA": [(33, -.9, 4.8), (36.5, -2.0, 8.6), (39.8, -2.0, 13.0), (39.8, -3.9, 15.0), (36.5, -5.5, 15.4)]}
    for n_, c in zip(names, cols):
        addr = D.ENCODER[n_][0]
        h = V(D.hole(addr))
        st = runs[n_][0]
        start = smooth_path([h + V((0, 0, .3)), h + V((-.2, .3, 1.5)), h.lerp(st, .5) + V((0, 0, 1.6)), st, runs[n_][3]], .5)[:-4]
        end = smooth_path([runs[n_][-4], runs[n_][-1], *[a_(*q) for q in slack[n_]], a_(tip + 1.0, ys[n_] * .97, zs[n_])], .5)[4:]
        path = start + runs[n_] + end
        bead = lathe("solder", [(0, -1.1), (.45, -.8), (.75, -.2), (.78, .3), (.5, .9), (0, 1.15)], solder(), 16)
        bead.data.transform(A @ Matrix.Translation((tip + 1.0, ys[n_], zs[n_])) @ Matrix.Rotation(-pi / 2, 4, "Y"))
        W[f"enc-{n_.lower()}"] = join(f"enc-{n_.lower()}", [tube(n_, path, D.LOOM_OD / 2, pvc(c), 10), joint(addr, .85, .6), bead])

    # --- motor cable: four wires leave the plug, close up into a ribbon, run round the front corner
    # and into a tied hank of the spare length on the floor in front of the board (photo) ---------------
    from parts import COIL_X
    out_x = -(D.MOTOR_W / 2 + 7.7)
    od = 1.25
    hole = {c: V(D.hole(a)) for a, c in D.COILS.items()}
    hx = sum(h.x for h in hole.values()) / 4
    hy = sum(h.y for h in hole.values()) / 4
    W["coil-plug"] = box("dupont", (2.5, 10.2, 14.0), (hx, hy, D.BOARD_TOP + D.SPACER_H + 7.1), mat("dupont", "#161618", .45, bump=(.3, .005)), .2, 2)
    # centreline of the ribbon: (point, direction its width points to, from red to black); measured on
    # the photo down to where it slips under the bracket's arm. Red is on the outside of the turn.
    dn = V((0, 0, -1))
    rib = [(V((-36.7, -22.3, 45.4)), V((.93, .25, -.25))), (V((-35.2, -28.0, 44.7)), V((.88, .42, -.2))), (V((-33.6, -33.0, 43.6)), V((.75, .65, -.2))), (V((-30.2, -36.6, 42.2)), V((.1, .98, -.2))),
           (V((-27.2, -35.0, 41.2)), V((-.85, .5, -.2))), (V((-29.4, -31.4, 40.6)), V((-.88, -.45, -.1))), (V((-33.2, -25.7, 39.8)), V((-.92, -.35, -.15))), (V((-35.6, -20.6, 38.9)), V((-.9, -.1, -.45))), (V((-35.0, -15.6, 37.4)), V((-.5, .2, -.85))), (V((-30.0, -13.3, 36.0)), dn)]
    cx, cy, turns, n_ = -5.5, -26.4, 8, 34
    a0 = .70 * pi
    for j in range(1, int((turns - .20) * n_) + 1):  # laid up from the top down, wider at the ends than under the tie
        f = j / n_
        a = a0 - 2 * pi * f
        layer = min(3, int(f / 2) + max(0, min(1, (f % 2 - 1.75) / .25)))
        nest = 1 - .20 * (f % 2)
        c_, s_ = math.cos(a), math.sin(a)
        x = cx + (28.6 - 2.4 * (f % 2)) * math.copysign(abs(c_) ** .8, c_)
        y = cy + (12.6 if x < 0 else 10.2) * nest * s_ * (.56 + .44 * abs(c_) ** 1.5)
        lift = max(0, (-x - 8) / 26) ** 1.3 * (11.0 - 2.6 * layer)     # the end near the plug rides up beside the heat sink
        wob = .35 * math.sin(2.3 * a + 1.7 * int(f)) + .2 * math.sin(5 * a + f)
        rib.append((V((x, y + .5 * math.sin(1.9 * a + 2.6 * int(f)), 25.0 - 6.0 * layer + lift + wob)), dn + V((0, .22 * math.sin(1.7 * a + 2.1 * int(f)), 0))))
    rib += [(V((10.0, -17.8, 7.3)), dn), (V((25.0, -15.6, 8.6)), dn), (V((35.4, -10.5, 13.5)), V((0, .5, -.86))), (V((36.0, -4.0, 20.0)), V((0, .85, -.5))), (V((29.5, 3.5, 27.6)), V((.3, .95, 0))), (V((hx + 5.0, hy - .5, 32.4)), V((0, 1, 0))), (V((hx + .9, hy, 32.2)), V((0, 1, 0))), (V((hx, hy, 29.6)), V((0, 1, 0)))]
    if (hole["black"].y - hole["red"].y) < 0:       # keep red over its own pin
        rib = rib[:-5] + [(p_, V((u_.x, -u_.y, u_.z))) for p_, u_ in rib[-5:]]
    # the four loose wires between the plug and the ribbon, each read off the photo; green rides on top
    # and all four clear the top of the bracket's clip on the wall (z 48.9, out to y = -15.2)
    loose = {"red": [(-35.3, -.2, 50.0), (-38.7, -4.4, 50.1), (-40.2, -9.0, 50.3), (-40.3, -13.5, 50.2), (-39.6, -17.8, 48.4)],
             "black": [(-35.3, -2.2, 50.9), (-37.4, -5.7, 51.0), (-38.0, -10.3, 50.6), (-37.5, -15.4, 50.0)],
             "green": [(-34.0, -3.4, 51.6), (-37.6, -5.0, 52.2), (-39.6, -8.3, 52.2), (-39.5, -11.9, 51.6), (-38.0, -16.0, 49.6)],
             "blue": [(-35.3, -2.9, 49.6), (-38.9, -5.4, 49.7), (-40.7, -9.0, 50.4), (-40.7, -13.2, 50.8), (-40.2, -16.4, 50.1), (-39.2, -19.0, 47.6)]}
    for i, c in enumerate(D.RIBBON):
        y0 = COIL_X[D.MOTOR_PLUG_ORDER.index(c)]
        z0 = D.MOTOR_Z + 4.5
        k = (i - 1.5) * (od + .03)
        q = [V((out_x + 2.2, y0, z0)), V((out_x - .6, y0, z0)), *(V(p_) for p_ in loose[c])]
        n_l = len(q) - 1
        q = [p_ + V((0, 0, motor_lift * (1 - max(0, m - 3) / (n_l - 2)))) for m, p_ in enumerate(q)]
        q += [p_ + u_.normalized() * k for p_, u_ in rib]
        q += [V((hole[c].x, hole[c].y, 28.0)), V((hole[c].x, hole[c].y, 25.0))]
        W[f"coil-{c}"] = tube(f"coil-{c}", smooth_path(q, .9), od / 2, mat(f"ribbon_{c}", RIBBON_COL[c], .32, coat=.25, coat_rough=.25, sss=.08, sss_scale=.5), 12)
    tie = [V((cx, cy + 8.0 * math.cos(t), 16.6 + 12.2 * math.sin(t))) for t in (2 * pi * i / 40 for i in range(41))]
    W["coil-tie"] = tube("tie", tie, .75, mat("tie", "#b08a5c", .6, sss=.1, sss_scale=.5), 10)

    for a, b in D.BRIDGES + (D.BRIDGES_DRV8825 if driver == "drv8825" else D.BRIDGES_TMC2209):                      # solder run along the board between joined holes
        p, q = V(D.hole(a)), V(D.hole(b))
        W.setdefault("_bridges", []).append(tube("bridge", [p.lerp(q, t / 6) + V((0, 0, -D.PCB_T - .15)) for t in range(7)], .6, solder(), 10))
    for r_, cols_ in ((4, "EFGHIJKL"), (9, "EFGHIJKL"), (14, "ABCDEFGH"), (20, "EFGHIJKL"), (3, "GHIJ")):
        for c in cols_:
            x, y, z = D.hole(f"{c}{r_}")
            b = dome(0, 0, 0, .9, 1.0)
            b.data.transform(Matrix.Translation((x, y, D.BOARD_Z)) @ Matrix.Rotation(pi, 4, "X"))
            W["_bridges"].append(b)
    W["solder-side"] = join("solder-side", W.pop("_bridges"))
    for k_, o in W.items():
        o.name = k_
    return W
