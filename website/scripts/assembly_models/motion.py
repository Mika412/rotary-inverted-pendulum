"""Does anything pass through anything while the rig is being built?

    node ../assembly_track.mts track.json
    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy --with scipy --with opencv-python-headless python motion.py track.json

Walks through the build as the site plays it. Points on every moving part are held
against the other parts, and points along every wire against all parts. Reports how
deep they get. What touches by design in the finished rig (press fits, pins in their
sockets) may touch that deep on the way in as well.
"""
from __future__ import annotations

import json
import multiprocessing as mp
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
PARTS, RIG = {}, {}
CLEAR, WIRE, TOUCH, LONG = .5, .5, 1.2, 1.25                                      # mm of overlap that is not worth a report
MATES = {("holder", "jaw-left"), ("holder", "jaw-right"),  # their axles run in the posts
         ("encoder", "encoder-socket-power"), ("encoder", "encoder-socket-i2c")}  # its own sockets


def load():
    import bpy
    from mathutils.bvhtree import BVHTree

    import lib
    import parts
    import tools
    import wires
    lib.reset()
    P = parts.build()
    P["driver-drv8825"] = P.pop("driver")
    W = wires.build()
    P.update({k: W[k] for k in ("spade-in", "spade-switched", "sleeve-in", "sleeve-switched", "motor-plug", "coil-plug", "encoder-socket-power", "encoder-socket-i2c") if k in W})
    P.update(tools.build())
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


def work(frames):
    out = []
    H = {k: (np.zeros(3), np.eye(3)) for k in PARTS}
    fits = RIG["fits"]
    for f in frames:
        O = poses(f)
        X = boxes(O)
        for a in f["moving"]:
            if a not in O:
                continue
            for b in O:
                if b == a or (b in f["moving"] and b < a):
                    continue
                if (X[a][0] > X[b][1]).any() or (X[b][0] > X[a][1]).any():
                    continue
                key = tuple(sorted((a, b)))
                if key in MATES or together(O[a], O[b]):
                    continue
                if key not in fits:
                    fits[key] = pair(*key, H)[0] if key[0] in H and key[1] in H else 0
                d, at = pair(a, b, O)
                if d > max(TOUCH if "iron" in key or "feed" in key else CLEAR, fits[key] + .25):
                    out.append((f["step"], "part", *key, round(d, 2), f["t"], np.round(at, 1).tolist()))
        for w, flat in f["ropes"].items():
            x = np.array(flat).reshape(-1, 3)
            m = np.r_[x, (x[1:] + x[:-1]) / 2]
            gap = RIG["gap"][w]
            long = np.linalg.norm(x[1:] - x[:-1], axis=1).sum() / gap / (len(x) - 1)
            if long > LONG:
                out.append((f["step"], "long", w, "(times its length)", round(float(long), 2), f["t"], []))
            run = np.r_[np.arange(len(x)), np.arange(len(x) - 1) + .5] * gap
            m = m[(run > 9) & (run < gap * (len(x) - 1) - 9)]
            lo, hi = m.min(0), m.max(0)
            for b in O:
                if (w, b) in MATES:
                    continue
                if (lo > X[b][1]).any() or (hi < X[b][0]).any():
                    continue
                d, at = depth(m, b, O[b])
                if d > WIRE:
                    out.append((f["step"], "wire", w, b, round(d, 2), f["t"], np.round(at, 1).tolist()))
            if (m[:, 2] < -.2).any():
                out.append((f["step"], "wire", w, "bench", round(float(-m[:, 2].min()), 2), f["t"], np.round(m[m[:, 2].argmin()], 1).tolist()))
    return out


def main():
    data = json.loads(Path(sys.argv[1]).read_text())
    load()
    RIG["fits"], RIG["gap"] = {}, data["gap"]
    F = data["frames"]
    n = min(10, mp.cpu_count())
    with mp.get_context("fork").Pool(n) as pool:
        found = [x for part in pool.map(work, [F[i::n] for i in range(n)]) for x in part]
    worst = {}
    for step, kind, a, b, d, t, at in found:
        w = worst.setdefault((step, kind, a, b), [0, 0, None, 0, 1e9, 0])
        w[3] += 1
        w[4], w[5] = min(w[4], t), max(w[5], t)
        if d > w[0]:
            w[:3] = [d, t, at]
    # a brush seen at one moment only, no deeper than a wire is thick, is let through
    worst = {k: w for k, w in worst.items() if w[3] > 1 or w[0] > 1.3}
    order = list(dict.fromkeys(f["step"] for f in F))
    for (step, kind, a, b), (d, t, at, c, t0, t1) in sorted(worst.items(), key=lambda q: (order.index(q[0][0]), -q[1][0])):
        print(f"{step:14s} {kind} {a:22s} {b:22s} {d:5.1f} mm at {t:6.1f} s {at}  ({t0:.1f}-{t1:.1f}, {c})")
    print(f"{len(F)} moments, {len(worst)} contacts")
    sys.exit(1 if worst else 0)


if __name__ == "__main__":
    main()
