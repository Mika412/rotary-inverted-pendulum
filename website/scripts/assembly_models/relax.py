"""Settle the wires: push every run clear of the others and of the parts, and change its shape as little as possible.

A route is drawn through points read off the photos, so two routes can end up a
fraction of a millimetre inside each other. Real wires cannot. Each run becomes a
chain of points that is pulled weakly towards where it was drawn, resists
bending, keeps its length, and is pushed out of anything it touches.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from scipy.spatial import cKDTree

GAP = .02          # air left between two wires, mm


@dataclass
class Run:
    path: list                          # points, mm
    r: object                           # radius, or one per point
    pin: tuple = (2.0, 2.0)             # length held still at each end
    touch: tuple = ()                   # parts this run is joined to: ignored near its ends
    zone: float = 5.0                   # ...within this distance of an end
    free: bool = True                   # False: an obstacle to the others, never moved
    mates: tuple = ()                   # runs it shares a sleeve with over its first 5.5 mm
    bond: tuple | None = None           # (run it is moulded to, first index here, first index there, pitch)
    hold: float = .02                   # pull towards the drawn route
    X: np.ndarray = field(default=None, repr=False)


def tree(objects):
    """One search tree over many objects, and the owner of every triangle in it."""
    vs, fs, own = [], [], []
    for k, o in objects.items():
        me, m, n = o.data, o.matrix_world, len(vs)
        me.calc_loop_triangles()
        vs += [m @ v.co for v in me.vertices]
        fs += [tuple(n + i for i in t.vertices) for t in me.loop_triangles]
        own += [k] * len(me.loop_triangles)
    return BVHTree.FromPolygons(vs, fs), own


def arc(X):
    return np.r_[0, np.cumsum(np.linalg.norm(np.diff(X, axis=0), axis=1))]


def settle(runs: dict[str, Run], objects, iters=300, log=False):
    names = list(runs)
    R = [runs[n] for n in names]
    for q in R:
        q.X = np.array([tuple(p) for p in q.path], float)
    size = [len(q.X) for q in R]
    off = np.r_[0, np.cumsum(size)]
    X = np.vstack([q.X for q in R])
    X0 = X.copy()
    N = len(X)
    own = np.repeat(np.arange(len(R)), size)
    rad = np.concatenate([np.full(len(q.X), q.r) if np.isscalar(q.r) else np.asarray(q.r, float) for q in R])
    S = np.concatenate([arc(q.X) for q in R])
    T = np.concatenate([np.full(len(q.X), arc(q.X)[-1]) for q in R])
    end = np.minimum(S, T - S)
    mob = np.ones(N)
    hold = np.concatenate([np.full(len(q.X), q.hold) for q in R])
    for i, q in enumerate(R):
        s = slice(off[i], off[i + 1])
        mob[s] = 0 if not q.free else np.clip((np.minimum(S[s] - q.pin[0], T[s] - S[s] - q.pin[1])) / 2.0, 0, 1)
    inner = np.array([k for i in range(len(R)) for k in range(off[i] + 1, off[i + 1] - 1)])
    lap0 = X0[inner] - (X0[inner - 1] + X0[inner + 1]) / 2
    seg = np.array([k for i in range(len(R)) for k in range(off[i], off[i + 1] - 1)])
    rest = np.linalg.norm(X0[seg + 1] - X0[seg], axis=1)
    B = []
    for i, q in enumerate(R):
        if q.bond:
            j, a, b, w = names.index(q.bond[0]), q.bond[1], q.bond[2], q.bond[3]
            n = min(size[i] - a, size[j] - b)
            B.append((np.arange(n) + off[i] + a, np.arange(n) + off[j] + b, np.full(n, w)))
    B = tuple(np.concatenate(z) for z in zip(*B)) if B else None
    bvh, part = tree(objects)
    ignore = [set(q.touch) for q in R]
    zone = [q.zone for q in R]
    rmax = rad.max()
    sleeved = [(i, names.index(m)) for i, q in enumerate(R) for m in q.mates]

    def spread(i, j, target, k=1.0, both=False):
        d = X[j] - X[i]
        L = np.linalg.norm(d, axis=1) + 1e-9
        e = target - L
        if not both:
            e = np.maximum(e, 0)
        w = mob[i] + mob[j]
        ok = (w > 0) & (np.abs(e) > 1e-5)
        i, j, d, L, e, w = i[ok], j[ok], d[ok], L[ok], e[ok], w[ok]
        g = (k * e / L / w)[:, None] * d
        mv, cnt = np.zeros_like(X), np.zeros(N)
        np.add.at(mv, i, -g * mob[i][:, None]); np.add.at(mv, j, g * mob[j][:, None])
        np.add.at(cnt, i, 1); np.add.at(cnt, j, 1)
        X[:] += mv / np.maximum(1, cnt / 2)[:, None]
        return e.max() if len(e) else 0

    def contacts():
        P = cKDTree(X).query_pairs(2 * rmax + GAP, output_type="ndarray")
        i, j = P[:, 0], P[:, 1]
        D = rad[i] + rad[j] + GAP
        keep = (own[i] != own[j]) | (np.abs(S[i] - S[j]) > 3.2 * D)
        keep &= (mob[i] + mob[j]) > 0
        for a, b in sleeved:
            keep &= ~((own[i] == a) & (own[j] == b) & (S[i] < 5.5)) & ~((own[j] == a) & (own[i] == b) & (S[j] < 5.5))
        return i[keep], j[keep], D[keep]

    def bodies():
        worst = 0
        for k in np.flatnonzero(mob > 0):
            q, n, f, d = bvh.find_nearest(Vector(X[k]), rad[k] + GAP)
            if q is None or (end[k] < zone[own[k]] and part[f] in ignore[own[k]]):
                continue
            v = Vector(X[k]) - q
            out = v.dot(n) >= 0
            push = (rad[k] + GAP - d) if out else (rad[k] + GAP + d)
            u = v / d if out and d > 1e-6 else n
            X[k] += np.array(u) * push * .8
            worst = max(worst, push)
        return worst

    for it in range(iters):
        late = it > iters * .72                       # last stretch: only separate, no more pulling back
        if not late:
            X += (X0 - X) * (hold * mob)[:, None]
        for _ in range(2 if it < iters - 30 else 0):       # the very end only separates
            lap = X[inner] - (X[inner - 1] + X[inner + 1]) / 2 - lap0
            X[inner] -= lap * (.35 if not late else .15) * mob[inner][:, None]
        if it < iters - 30:
            spread(seg, seg + 1, rest, .5, True)
        if B and it < iters - 30:
            spread(B[0], B[1], B[2], .9, True)
        c = contacts()
        a = spread(*c, .9)
        b = bodies() if it % 3 == 0 or late else 0
        if log and it % 20 == 0:
            print(f"  settle {it}: wire {a:.2f} body {b:.2f}")
    for i, q in enumerate(R):
        q.X = X[off[i]:off[i + 1]]
    return {n: q.X for n, q in runs.items()}
