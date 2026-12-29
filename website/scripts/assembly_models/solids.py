"""The solid shapes of the parts, and how far things reach into them: what bake.py
holds the wires and the moving parts against.

What touches by design in the finished rig (press fits, pins in their sockets)
may touch that deep on the way in as well, so bake.py measures that too.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
PARTS = {}


def load():
    import bpy
    from mathutils.bvhtree import BVHTree

    import dims as D
    import lib
    import parts
    import wires
    lib.reset()
    P = parts.build()
    P["driver-drv8825"] = P.pop("driver")
    P["driver-tmc2209"] = parts.tmc2209()                    # in the same place: the wires have to clear both
    P["driver-tmc2209"].matrix_world = parts.driver_place()
    W = wires.build()
    P.update({k: W[k] for k in ("spade-in", "spade-switched", "sleeve-in", "sleeve-switched", "motor-plug", "coil-plug", "encoder-socket-power", "encoder-socket-i2c") if k in W})
    P["board-wires"] = lib.join("board-wires", [W[w["id"]] for w in D.WIRES])
    bpy.context.view_layer.update()
    for k, o in P.items():
        M = o.matrix_world
        v = np.array([tuple(M @ x.co) for x in o.data.vertices])
        f = [tuple(p.vertices) for p in o.data.polygons]
        c = np.array([v[list(p)].mean(0) for p in f])
        pts = np.r_[v, c]
        if len(pts) > 1400:
            pts = pts[np.random.default_rng(1).choice(len(pts), 1400, replace=False)]
        PARTS[k] = (BVHTree.FromPolygons(v.tolist(), f), pts, v.min(0), v.max(0))


def inside(tree, q):
    """Counts the faces a ray leaves and enters: right even where the shells of one part overlap."""
    from mathutils import Vector
    votes = 0
    for d in (Vector((.31, .17, .94)), Vector((-.77, .52, .37)), Vector((.12, -.88, -.46))):
        d.normalize()
        o, net = Vector(q), 0
        for _ in range(60):
            co, n, _, dist = tree.ray_cast(o, d)
            if co is None:
                break
            net += 1 if n.dot(d) > 0 else -1
            o = co + d * 1e-4
        votes += net > 0
    return votes >= 2


def rot(q):
    w, x, y, z = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def depth(p, part, pose, floor=.2):
    """Deepest point of p (world) in a part, mm."""
    tree, _, lo, hi = PARTS[part]
    q = (p - pose[0]) @ pose[1]                           # world to the part's own frame
    near = np.flatnonzero(((q > lo) & (q < hi)).all(1))
    deep = []
    for i in near:
        co, n, _, d = tree.find_nearest(q[i].tolist())
        if co is not None and d > floor and float(np.dot(q[i] - np.array(co), np.array(n))) < 0:
            deep.append((d, i))
    for d, i in sorted(deep, reverse=True)[:40]:
        if inside(tree, q[i].tolist()):
            return d, p[i]
    return 0.0, None


def poses(frame):
    return {k: (np.array(v[:3]), rot(v[3:])) for k, v in frame["at"].items() if k in PARTS}


def together(a, b):
    """Already fitted to each other as in the finished rig."""
    return np.abs(a[1] - b[1]).max() < 1e-3 and np.linalg.norm(a[1].T @ a[0] - b[1].T @ b[0]) < .02


def pair(a, b, O):
    d1, x1 = depth(PARTS[a][1] @ O[a][1].T + O[a][0], b, O[b])
    d2, x2 = depth(PARTS[b][1] @ O[b][1].T + O[b][0], a, O[a])
    return (d1, x1) if d1 >= d2 else (d2, x2)


def boxes(O):
    out = {}
    for k, (p, R) in O.items():
        lo, hi = PARTS[k][2:]
        c, h = (lo + hi) / 2, (hi - lo) / 2
        m, e = R @ c + p, np.abs(R) @ h
        out[k] = (m - e, m + e)
    return out
