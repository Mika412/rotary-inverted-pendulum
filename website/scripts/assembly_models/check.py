"""Three checks on the model: wiring against the firmware, sizes against the specs, fit against the prints.

    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy python check.py [wiring|size|fit]
"""
from __future__ import annotations

import re
import sys
from math import pi
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dims as D

REPO = Path(__file__).resolve().parents[3]
bad: list[str] = []


def expect(ok, msg):
    print(("  ok   " if ok else "  FAIL ") + msg)
    if not ok:
        bad.append(msg)


def nets(driver):
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            x = parent[x]
        return x

    def link(a, b):
        parent[find(a)] = find(b)

    for a, b in D.BRIDGES + (D.BRIDGES_DRV8825 if driver == "drv8825" else D.BRIDGES_TMC2209):
        ca, ra, cb, rb = D.COLS.index(a[0]), int(a[1:]), D.COLS.index(b[0]), int(b[1:])
        expect(abs(ca - cb) + abs(ra - rb) == 1, f"bridge {a}-{b} joins neighbours") if abs(ca - cb) + abs(ra - rb) != 1 else None
        link(a, b)
    for w in D.WIRES:
        link(w["a"], w["b"])
    for net, holes in D.JACK_LEADS.items():
        for h in holes:
            link(f"jack {net}", h)
    return find


def wiring():
    ino = (REPO / "firmware/RLControl/RLControl.ino").read_text()
    pins = {k: int(re.search(rf"const int {n}_PIN = (\d+);", ino).group(1)) for k, n in (("dir", "DIR"), ("step", "STEP"), ("enable", "ENABLE"))}
    print("firmware pins", pins)
    for drv, table in (("drv8825", D.DRV8825), ("tmc2209", D.TMC2209)):
        print(drv)
        f = nets(drv)
        n = lambda side, p: D.nano_hole(side, p)
        d = lambda side, p: D.drv_hole(side, p, table)
        same = lambda a, b, msg: expect(f(a) == f(b), f"{msg}: {a} - {b}")
        for k, p in (("dir", "DIR"), ("step", "STEP"), ("enable", "EN")):
            expect(D.PINS[k] == f"D{pins[k]}", f"{k} uses the firmware's pin D{pins[k]}")
            same(n("D", f"D{pins[k]}"), d("logic", p), f"Nano D{pins[k]} to driver {p}")
        same(n("A", "A4"), D.ENCODER["SDA"][0], "Nano A4 to encoder SDA")
        same(n("A", "A5"), D.ENCODER["SCL"][0], "Nano A5 to encoder SCL")
        same(n("A", "5V"), D.ENCODER["VCC"][0], "5 V to encoder VCC")
        same(n("A", "GND"), D.ENCODER["GND"][0], "ground to encoder GND")
        for p in ("GND", "GND2"):
            same("jack GND", d("motor", p), f"jack ground to driver {p}")
        same("jack GND", n("A", "GND"), "jack ground to Nano GND")
        same("jack GND", D.CAP_ELEC["minus"], "ground to capacitor (-)")
        same("jack +12 V", d("motor", "VMOT"), "switched 12 V to driver VMOT")
        same("jack +12 V", n("A", "VIN"), "switched 12 V to Nano VIN")
        same("jack +12 V", D.CAP_ELEC["plus"], "switched 12 V to capacitor (+)")
        for h, p in zip(D.COIL_HEADER, table["motor"][2:6]):
            same(h, d("motor", p), f"motor header to {p}")
        if drv == "drv8825":
            for p in ("M0", "M1", "M2"):
                same(n("A", "5V"), d("logic", p), f"1/32 step: {p} high")
            same(d("logic", "RST"), d("logic", "SLP"), "RESET-SLEEP bridge")
        else:
            same(n("A", "5V"), d("logic", "MS1"), "1/32 step: MS1 high")
            same(n("A", "5V"), d("motor", "VIO"), "5 V to VIO")
            expect(f(d("logic", "MS2")) != f(n("A", "5V")), "1/32 step: MS2 not high")
            expect(f(d("logic", "UART_RX")) != f(d("logic", "CLK")), "no RESET-SLEEP bridge left in")
        roots = {k: f(v) for k, v in {"12 V": "jack +12 V", "ground": "jack GND", "5 V": n("A", "5V"), "step": n("D", "D9"), "dir": n("D", "D2"), "enable": n("D", "D5"), "sda": n("A", "A4"), "scl": n("A", "A5"),
                                      **{f"coil {h}": h for h in D.COIL_HEADER}, **{f"Nano {p}": n(s, p) for s, p in (("D", "D8"), ("D", "D6"), ("D", "D4"), ("D", "D3"), ("A", "A6"), ("A", "A7"), ("A", "RST"))}}.items()}
        expect(len(set(roots.values())) == len(roots), f"no shorts between {len(roots)} nets")


def size():
    import lib, parts
    lib.reset()
    want = {  # mm, from datasheets, the bill of materials, or the photo-scaled measurement in dims.py
        "protoboard": ((60, 40, 1.6), .05), "coin": ((25.91, 25.91, 2.03), .03), "magnet": ((4, 4, 2), .01), "bearing": ((7, 22, 22), .02),
        "motor-heatsink": ((40, 40, 11), .35), "switch": ((23.2, 23.2, None), .1), "jack-nut": ((None, 11, 2.4), .1)}
    P = parts.build()
    for k, (w, tol) in want.items():
        v = [q.co for q in P[k].data.vertices]
        s = [max(c[i] for c in v) - min(c[i] for c in v) for i in range(3)]
        s2 = s if k != "jack-nut" else [None, min(s[0], s[1]), s[2]]
        expect(all(b is None or abs(a - b) <= tol for a, b in zip(s2, w)), f"{k}: {' x '.join(f'{x:.2f}' for x in s)} mm")
    m, sh = P["motor"], P["motor-shaft"]
    top = max((sh.matrix_world @ v.co).z for v in sh.data.vertices)
    expect(abs(top - (D.MOTOR_FACE_Z + D.SHAFT_L)) < .05, f"shaft tip at z = {top:.2f}")
    expect(top < D.ARM_Z + D.ARM_BORE_DEPTH, f"shaft stops {D.ARM_Z + D.ARM_BORE_DEPTH - top:.2f} mm short of the bore's end")
    expect(D.LID_Z < D.MOTOR_FACE_Z + D.PILOT_H < D.LID_Z + 2, f"the motor's pilot ring sits {D.MOTOR_FACE_Z + D.PILOT_H - D.LID_Z:.2f} mm up inside the lid's 2 mm thick hole (video)")


def fit():
    """How far does any part push into a printed part, and do bought parts run into each other?"""
    import lib, parts, wires
    from mathutils.bvhtree import BVHTree
    lib.reset()
    P = parts.build()
    W = wires.build()
    allow = {("bearing", "arm"): .12, ("pendulum", "bearing"): .12, ("motor-shaft", "arm"): .1, ("magnet", "pendulum"): .1, ("motor", "bracket"): .08, ("switch", "base"): .25,
             ("jack", "base"): .25, ("bracket", "base"): .1, ("lid", "base"): .1, ("as5600", "arm"): .4}     # two bumps near the groove's mouth grip the board on purpose
    trees, inv = {}, {}
    for k in ("base", "lid", "bracket", "arm", "pendulum"):
        o = P[k]
        me = o.data
        me.calc_loop_triangles()
        trees[k] = BVHTree.FromPolygons([v.co for v in me.vertices], [t.vertices for t in me.loop_triangles])
        inv[k] = o.matrix_world.inverted()

    def inside(t, p):
        from mathutils import Vector
        n, q, d = 0, p.copy(), Vector((.0123, .0277, 1)).normalized()
        while n < 60:
            h = t.ray_cast(q, d)
            if h[0] is None:
                break
            n += 1
            q = h[0] + d * 1e-4
        return n % 2 == 1

    for k, t in trees.items():
        for n, o in {**P, **W}.items():
            if n == k or (n in trees and list(trees).index(n) < list(trees).index(k) and n != "bracket"):
                continue
            m = inv[k] @ o.matrix_world
            vs = o.data.vertices
            step = max(1, len(vs) // 9000)
            worst, at = 0.0, None
            for i in range(0, len(vs), step):
                p = m @ vs[i].co
                q, nn, _, d = t.find_nearest(p, 3.0)
                if q is not None and d > worst and (p - q).dot(nn) < 0 and inside(t, p):
                    worst, at = d, o.matrix_world @ vs[i].co
            lim = allow.get((n, k), allow.get((k, n), .06))
            if worst > .02:
                expect(worst <= lim, f"{n} into {k}: {worst:.2f} mm (allowed {lim}) at {tuple(round(x, 1) for x in at)}")
    # wires against everything that is not a print
    solids = {k: o for k, o in P.items() if k not in trees}
    T = {}
    for k, o in solids.items():
        o.data.calc_loop_triangles()
        T[k] = BVHTree.FromPolygons([o.matrix_world @ v.co for v in o.data.vertices], [t.vertices for t in o.data.loop_triangles])
    meets = {("power-switched", "protoboard"), ("solder-side", "*"), ("coil-plug", "header-coil"), ("spade-switched", "switch"), ("spade-in", "switch"), ("sleeve-switched", "switch"), ("sleeve-in", "switch"), ("shrink-plus", "jack"), ("shrink-minus", "jack"), ("power-in", "jack"), ("gnd-loop-1", "nano-socket-a")}   # soldered or crimped together
    for n, o in W.items():
        o.data.calc_loop_triangles()
        t = BVHTree.FromPolygons([o.matrix_world @ v.co for v in o.data.vertices], [x.vertices for x in o.data.loop_triangles])
        for k, s in T.items():
            if (n, k) in meets or (n, "*") in meets or (k == "protoboard" and (n in {w["id"] for w in D.WIRES} or n.startswith(("enc-", "gnd-")))):
                continue
            if n.startswith("enc-") and k.startswith("encoder-socket") or n.startswith("coil-") and k == "motor-plug":
                continue
            h = t.overlap(s)
            if h:
                f = o.data.loop_triangles[h[len(h) // 2][0]]
                c = o.matrix_world @ o.data.vertices[f.vertices[0]].co
                expect(False, f"wire {n} touches {k} ({len(h)} faces) near {tuple(round(x, 1) for x in c)}")


if __name__ == "__main__":
    for f in sys.argv[1:] or ("wiring", "size", "fit"):
        print("==", f)
        globals()[f]()
    print("\n" + (f"{len(bad)} problem(s)" if bad else "all good"))
    sys.exit(bool(bad))
