"""Looks for wires that go through anything: every wire as the page draws it, over its full length, against every
other wire, itself, the mat and every part, at every moment of the build.

    node scripts/assembly_drawn.mts drawn.jsonl
    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy --with scipy python scripts/assembly_models/look.py drawn.jsonl

It reads the files the page reads and knows nothing of how the wires were worked out. The only places left out
are the joints listed below, where a wire is soldered, crimped or plugged in, and only over the length of the joint.
"""
from __future__ import annotations

import json
import multiprocessing as mp
import sys
import time
from itertools import combinations
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

LIMIT = .15                                      # deeper than this counts, mm: a sixth of the thinnest wire's thickness cannot be seen
GLB = Path(__file__).resolve().parents[2] / "public/assembly/rig.glb"
BOARD = ("vmot", "gnd-link", "v5-driver", "vin", "gnd-nano", "v5-mode", "step", "enable", "dir")
GROUND = ("gnd-board", "gnd-loop-1", "gnd-loop-2")
JOINTS = {                                       # wire: (end, part it is joined to there, over how many mm)
    "power-in": [("a", "jack", 4.5), ("b", "spade-in", 8)], "power-switched": [("a", "protoboard", 3), ("b", "spade-switched", 8)],
    **{k: [("a", "jack", 4.5), ("b", "protoboard", 3), ("b", "nano-socket-a", 1)] for k in GROUND},
    **{f"enc-{k}": [("a", "protoboard", 3), ("b", f"encoder-socket-{s}", 3.5)] for k, s in (("vcc", "power"), ("gnd", "power"), ("scl", "i2c"), ("sda", "i2c"))},
    **{f"motor-a/coil-{k}": [("a", "motor-plug", 4), ("b", "hank", 1.2)] for k in ("red", "blue", "green", "black")},
    **{f"motor-b/coil-{k}": [("a", "hank", 1.2), ("b", "coil-plug", 4)] for k in ("red", "blue", "green", "black")},
    **{k: [("a", "protoboard", 2.6), ("b", "protoboard", 2.6)] for k in BOARD},
    "shrink-plus": [("a", "jack", 4.7)], "shrink-minus": [("a", "jack", 4.7)]}
INSIDE = {"shrink-plus": ("power-in",), "shrink-minus": GROUND}          # heat shrink, and what runs in it
PARTS = {}


def load():
    import bpy
    from mathutils.bvhtree import BVHTree
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(GLB))
    bpy.context.view_layer.update()
    pieces = {}
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        k, p = o.name, o
        while p.parent:
            p = p.parent
            k = p.name if p.name != "Scene" else k
        o.data.calc_loop_triangles()
        M = np.array(o.matrix_world)
        v = np.array([x.co[:] for x in o.data.vertices]) @ M[:3, :3].T + M[:3, 3]
        a = pieces.setdefault(k, ([], [], [0]))
        a[0].append(np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1) * 1000)                # the rig's own axes, mm
        a[1].append(np.array([t.vertices[:] for t in o.data.loop_triangles]) + a[2][0])
        a[2][0] += len(v)
    for k, (v, f, _) in pieces.items():
        v = np.vstack(v)
        PARTS[k] = (BVHTree.FromPolygons(v.tolist(), np.vstack(f).tolist()), v.min(0), v.max(0))


def fine(w, step=.2):
    """Points every `step` mm along the part of the wire that is drawn: x, y, z, radius; how far along; its whole length."""
    a = np.array(w["at"]).reshape(-1, 4)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(a[:, :3], axis=0), axis=1))]
    t = np.linspace(0, s[-1], int(max(4, np.ceil(s[-1] / step))) + 1)
    u = np.interp(t, s, np.linspace(0, 1, len(a)))
    k = (u >= w["ends"][0] - 1e-6) & (u <= w["ends"][1] + 1e-6)
    return np.stack([np.interp(t, s, a[:, i]) for i in range(4)], 1)[k], t[k], s[-1]


def look(line):
    from solids import inside, rot
    moment, out = json.loads(line), []
    W = [(w["id"], *fine(w)) for w in moment["wires"]]

    def note(a, b, by, p):
        i = int(np.argmax(by))
        if by[i] > LIMIT:
            out.append((moment["step"], a, b, float(by[i]), moment["t"], p[i, :3].round(1).tolist()))

    for (a, p, s, L), (b, q, u, M) in combinations(W, 2):
        if a == b or (p[:, :3].min(0) - 3 > q[:, :3].max(0)).any() or (q[:, :3].min(0) - 3 > p[:, :3].max(0)).any():
            continue
        d, j = cKDTree(q[:, :3]).query(p[:, :3])
        by = p[:, 3] + q[j, 3] - d
        if a in INSIDE.get(b, ()):                       # it may touch the wall of its heat shrink, not come through it
            by = np.where((j > 1) & (j < len(q) - 2) & (by > 0), d + p[:, 3] - q[j, 3], 0)
        elif a in GROUND and b in GROUND:                # their bare ends are soldered together
            by[(s < 2.6) & (u[j] < 2.6)] = 0
        note(a, b, by, p)
    for a, p, s, L in W:
        r = p[:, 3].max()
        note(a, "(mat)", p[:, 3] - p[:, 2], p)
        near = cKDTree(p[:, :3]).query_pairs(2 * r - LIMIT, output_type="ndarray")
        near = near[np.abs(s[near[:, 0]] - s[near[:, 1]]) > 5 * r + 1]
        if len(near):
            i, j = near.T
            note(a, "(itself)", p[i, 3] + p[j, 3] - np.linalg.norm(p[i, :3] - p[j, :3], axis=1), p[i])
        lo, hi = p[:, :3].min(0) - r, p[:, :3].max(0) + r
        for k, v in moment["at"].items():
            if k not in PARTS:
                continue
            tree, A, B = PARTS[k]
            o, R = np.array(v[:3]), rot(v[3:])
            m, e = R @ ((A + B) / 2) + o, np.abs(R) @ ((B - A) / 2)
            if (lo > m + e).any() or (hi < m - e).any():
                continue
            q, by = (p[:, :3] - o) @ R, np.zeros(len(p))
            free = ((q > A - r) & (q < B + r)).all(1)
            for end, part, l in JOINTS.get(a, ()):
                if part == k:
                    free &= (s if end == "a" else L - s) >= l
            for i in np.flatnonzero(free):
                c, n, _, d = tree.find_nearest(q[i].tolist(), r + 8)
                if c is None:
                    continue
                if (q[i] - np.array(c)) @ np.array(n) < 0 and inside(tree, q[i].tolist()):
                    by[i] = p[i, 3] + d
                elif d < p[i, 3]:
                    by[i] = p[i, 3] - d
            note(a, k, by, p)
    return out


def main():
    clock = time.time()
    load()
    worst, moments = {}, 0
    with open(sys.argv[1]) as f, mp.get_context("fork").Pool(min(12, mp.cpu_count())) as pool:
        for found in pool.imap(look, f, 8):
            moments += 1
            for step, a, b, d, t, p in found:
                w = worst.setdefault((a, b), [0, "", 0, None, {}])
                w[4][step] = w[4].get(step, 0) + 1
                if d > w[0]:
                    w[:4] = [d, step, t, p]
    for (a, b), (d, step, t, p, n) in sorted(worst.items(), key=lambda q: -q[1][0]):
        print(f"{a:15s} {b:22s} {d:5.2f} mm in {step} at {t:5.2f} s {p} | {' '.join(f'{k}:{c}' for k, c in n.items())}")
    print(f"{time.time() - clock:.1f} s, {moments} moments, {len(worst)} faults")
    sys.exit(1 if worst else 0)


if __name__ == "__main__":
    main()
