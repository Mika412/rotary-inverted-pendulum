"""Works out how the wires lie at every moment of the story, and checks what comes out.

    node scripts/assembly_story.mts story.json
    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy --with scipy --with opencv-python-headless \
        python scripts/assembly_models/bake.py story.json public/assembly/motion.json

A wire bends as its copper and its jacket let it (rod.py), keeps its length, has
weight, keeps part of every bend, and is pushed out of everything it touches, as
printed and as measured. It has no swing: it lies the way a wire lies that is moved
slowly by hand. The check then reads the stored file, as the page does, and holds
every moving part and every wire against everything else, thirty times a second.
Both drivers are in the way, as the file serves both.

`--check` only checks. `--only=encoder` works out one wire and keeps the others.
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
import solids as M  # noqa: E402
from rod import Rod  # noqa: E402

GAP = .12                                        # air left round a wire, mm
OWN = {                                          # what each wire is fixed to: there its ends go in
    "encoder": ("encoder-socket-power", "encoder-socket-i2c", "protoboard", "as5600"),
    "motor-a": ("motor-plug", "hank", "motor"), "motor-b": ("coil-plug", "hank", "header-coil"),
    "power-in": ("jack", "spade-in", "sleeve-in", "switch"), "power-switched": ("protoboard", "spade-switched", "sleeve-switched", "switch"),
    **{k: ("protoboard", "jack", "nano-socket-a", "nano-socket-d") for k in ("gnd-board", "gnd-loop-1", "gnd-loop-2")}}
HAND = 12                                        # how firmly a wire is bent by hand, mN/mm
SUB = 1.6                                        # the most anything moves between two looks at what is in the way, mm
ORDER = [["gnd-board", "gnd-loop-1", "motor-b"], ["gnd-loop-2", "power-switched"], ["power-in", "motor-a"], ["encoder"]]        # each group keeps clear of those before it
DATA = {}


def near(p, r, poses, own, ends, push):
    """Push the points p (radius r) out of the parts. With push=False: how deep each one is."""
    deep = np.zeros(len(p))
    who = [""] * len(p)
    lo, hi = p.min(0) - r, p.max(0) + r
    for k, (pos, R) in poses.items():
        tree, _, a, b = M.PARTS[k]
        c, h = (a + b) / 2, (b - a) / 2
        m, e = R @ c + pos, np.abs(R) @ h
        if (lo > m + e).any() or (hi < m - e).any():
            continue
        q = (p - pos) @ R
        for i in np.flatnonzero(((q > a - r) & (q < b + r)).all(1)):
            if k in own and ends[i]:
                continue
            co, n, _, d = tree.find_nearest(q[i].tolist(), r + 6)
            if co is None:
                continue
            v = q[i] - np.array(co)
            inn = v @ np.array(n) < 0 and M.inside(tree, q[i].tolist())
            if not inn and d >= r:
                continue
            by = r + d if inn else r - d
            if by > deep[i]:
                deep[i], who[i] = by, k
            if push:
                u = -v / d if inn and d > 1e-6 else v / d if d > 1e-6 else np.array(n)
                q[i] += u * by
                p[i] = R @ q[i] + pos
    return deep, who


def contacts(x, r, poses, own, ends, other, reach):
    """What a wire is near to, as flat walls: point, share of it (the rest is the next one's), way out, and where along that way the wall is."""
    n = len(x)
    p = np.empty((2 * n - 1, 3))
    p[::2], p[1::2] = x, (x[1:] + x[:-1]) / 2
    I, share = np.arange(2 * n - 1) // 2, np.where(np.arange(2 * n - 1) % 2, .5, 1.)
    end = ends[I]
    out = []
    lo, hi = p.min(0) - reach, p.max(0) + reach
    for k, (pos, R) in poses.items():
        tree, _, a, b = M.PARTS[k]
        m, e = R @ ((a + b) / 2) + pos, np.abs(R) @ ((b - a) / 2)
        if (lo > m + e).any() or (hi < m - e).any():
            continue
        q = (p - pos) @ R
        over = np.zeros(len(p), bool)
        if k == "base":
            # over the edge of a wall it lies on the rim, whichever side of the wall is nearer
            for ax in (0, 1):
                for w in (-42.6, 42.6):
                    s = q[::2, ax] - w
                    for i in np.flatnonzero((s[:-1] < 0) != (s[1:] < 0)):
                        f = s[i] / (s[i] - s[i + 1])
                        c_ = q[2 * i] * (1 - f) + q[2 * i + 2] * f
                        if abs(c_[1 - ax]) < 43.6 and c_[2] < 70 + reach and c_[2] > 6:
                            out.append((i, 1 - f, *R[:, 2], R[:, 2] @ pos + 70 + r))
                            over[max(0, 2 * i - 2):2 * i + 5] = True
                            for way in (-1, 1):          # and so does what runs along the top of the wall
                                j = i if way < 0 else i + 1
                                while 0 <= j < n and abs(q[2 * j, ax] - w) < 1.25 and q[2 * j, 2] > 60:
                                    out.append((j, 1., *R[:, 2], R[:, 2] @ pos + 70 + r))
                                    over[max(0, 2 * j - 1):2 * j + 2] = True
                                    j += way
            for i in np.flatnonzero(over):               # with solid wall right below, it lies on that
                hit = tree.ray_cast((q[i, 0], q[i, 1], 90.), (0., 0., -1.))[0]
                if hit is not None and hit[2] > 69:
                    out.append((I[i], share[i], *R[:, 2], R[:, 2] @ pos + hit[2] + r))
                else:
                    over[i] = False                      # beside the wall: its side counts as usual
        for i in np.flatnonzero(~over & ((q > a - reach) & (q < b + reach)).all(1)):
            if k in own and end[i]:
                continue
            co, nm, _, d = tree.find_nearest(q[i].tolist(), reach + 4)
            if co is None:
                continue
            v = q[i] - np.array(co)
            if v @ np.array(nm) < 0 and M.inside(tree, q[i].tolist()):
                u, d = (-v / d if d > 1e-6 else np.array(nm)), -d
            elif d > reach:
                continue
            else:
                u = v / d if d > 1e-6 else np.array(nm)
            u = R @ u
            out.append((I[i], share[i], *u, u @ p[i] - d + r))
    if other is not None:
        tree, X, rad = other
        for i, near_ in enumerate(tree.query_ball_point(p, r + 1.3 + 1.5)):
            if not near_ or end[i]:
                continue
            for j in sorted(near_, key=lambda j: np.linalg.norm(p[i] - X[j]) - rad[j])[:2]:
                v = p[i] - X[j]
                d = np.linalg.norm(v)
                if 1e-6 < d < r + rad[j] + 1.5:
                    out.append((I[i], share[i], *(v / d), v @ X[j] / d + r + rad[j]))
    out += [(i, 1., 0., 0., 1., r) for i in range(n)]                                                # the mat
    return np.array(out).reshape(-1, 6)


def wall(C):
    """The walls as the rod wants them: those it is pressed into."""
    if not len(C):
        return lambda x: []
    i, a, u, c = C[:, 0].astype(int), C[:, 1], C[:, 2:5], C[:, 5]

    def touch(x):
        j = np.minimum(i + 1, len(x) - 1)
        deep = c - (u * (a[:, None] * x[i] + (1 - a)[:, None] * x[j])).sum(1)
        k = deep > 0
        return [(i[k], a[k], u[k], deep[k])] if k.any() else []
    return touch


def blend(a, b, k):
    p = {}
    for key, v in b.items():
        w = a.get(key, v)
        if w == v:
            p[key] = (np.array(v[:3]), M.rot(v[3:]))
            continue
        q0, q1 = np.array(w[3:]), np.array(v[3:])
        q = q0 * (1 - k) + q1 * k * (1 if q0 @ q1 >= 0 else -1)
        p[key] = (np.array(w[:3]) * (1 - k) + np.array(v[:3]) * k, M.rot(q / np.linalg.norm(q)))
    return p


class Wire:
    """One wire on its way through the story."""

    def __init__(self, name, f):
        G, s = DATA["ropes"][name], f["ropes"][name]
        self.name, self.g, self.r = name, G["gap"], G["r"] + GAP
        aim = np.array(G.get("start") or s["aim"]).reshape(-1, 3)
        self.rod = Rod(aim, self.g, self.r, name)
        self.n = len(aim)
        self.ends = np.minimum(np.arange(self.n), np.arange(self.n)[::-1]) * self.g < 16
        self.had = np.zeros(self.n)
        self.was = f
        for _ in range(6):
            self.go(f, None)

    def go(self, f, other):
        """On to the next moment, in steps small enough that nothing gets past a wall."""
        s, w = f["ropes"][self.name], self.was["ropes"][self.name]
        pull, had = np.array(s["pull"]), self.had
        aim, old = np.array(s["aim"]).reshape(-1, 3), np.array(w["aim"]).reshape(-1, 3)
        n = self.n
        A, B = (np.r_[np.array(q["a"]), np.array(q["b"])[::-1]] for q in (w, s))
        k = len(s["a"])
        tip = np.r_[np.arange(k), np.arange(n - len(s["b"]), n)]
        lo, hi = self.rod.x.min(0) - 6, self.rod.x.max(0) + 6
        far = np.linalg.norm(B - A, axis=1).max()
        if (pull > .995).any():
            far = max(far, np.linalg.norm(aim - old, axis=1)[(pull > .995) & (had > .995)].max(initial=0))
        for key, v in f["at"].items():
            u = self.was["at"][key]
            if u != v and key in M.PARTS:
                a, b = M.PARTS[key][2:]
                P, Q = (np.array(u[:3]), M.rot(u[3:])), (np.array(v[:3]), M.rot(v[3:]))
                c, h = (a + b) / 2, (b - a) / 2
                m, e = Q[1] @ c + Q[0], np.abs(Q[1]) @ h + 12
                if (lo < m + e).all() and (hi > m - e).all():
                    far = max(far, *(np.linalg.norm(Q[1] @ x + Q[0] - P[1] @ x - P[0]) for x in (c - h, c + h, c)))
        steps = int(min(14, np.ceil(far / SUB))) or 1
        for i in range(1, steps + 1):
            u, w_ = i / steps, (i - 1) / steps
            now, goal = had + (pull - had) * u, old + (aim - old) * u
            now[(had > .995) & (pull > .995)] = 1
            fresh = had < .01
            goal[fresh] = aim[fresh]
            rising = pull >= had
            # by hand: what is left of the way to its place shrinks as the pull grows, wherever that place goes meanwhile
            then, off = had + (pull - had) * w_, old + (aim - old) * w_
            off[fresh] = aim[fresh]
            left = np.clip((1 - now) / np.maximum(1 - then, 1e-6), 0, 1)
            to = np.where(rising[:, None], goal + (self.rod.x - off) * left[:, None], goal)
            fixed = now > .995
            to[tip] = A + (B - A) * u
            hand = np.where(fixed, 0, HAND * now / (1.002 - now))
            hand[~rising] = 0
            slow = np.where(rising, 0, HAND * now / (1.002 - now))
            fixed[tip] = True
            if fixed.all():
                self.rod.x = to.copy()
                continue
            poses = blend(self.was["at"], f["at"], u)
            poses = {k: v for k, v in poses.items() if k in M.PARTS}
            C = contacts(self.rod.x, self.r, poses, OWN.get(self.name, ()), self.ends, other, 3)
            seen = C[:0]
            for _ in range(6):                       # looked at again until it is really clear of everything
                x = self.rod.x.copy()
                self.rod.settle(fixed, to, hand, to, wall(np.vstack([C, seen])), slow=slow)
                seen, C = C, contacts(self.rod.x, self.r, poses, OWN.get(self.name, ()), self.ends, other, 3)
                if np.linalg.norm(self.rod.x - x, axis=1).max() < 2.5 and not any((deep > .12).any() for *_, deep in wall(C)(self.rod.x)):
                    break
        self.had, self.was = pull, f
        return self.rod.x


    def touched(self, f, other):
        poses = {k: (np.array(v[:3]), M.rot(v[3:])) for k, v in f["at"].items() if k in f["moving"] and k in M.PARTS}
        return any((deep > .12).any() for *_, deep in wall(contacts(self.rod.x, self.r, poses, OWN.get(self.name, ()), self.ends, other, 1))(self.rod.x))


def lines(X, names):
    P, r = [], []
    for k in names:
        x = X[k]
        P += [x, (x[1:] + x[:-1]) / 2]
        r += [np.full(2 * len(x) - 1, DATA["ropes"][k]["r"] + GAP)]
    return (cKDTree(np.vstack(P)), np.vstack(P), np.concatenate(r)) if P else None


def bake(job):
    name, before = job
    frames, swing = DATA["frames"], DATA["swing"]

    def lie(f):                                      # the other wires, as far as it is known how they lie
        X = {k: at(before[k]["t"], before[k]["x"], f["t"]) for k in before}
        X.update({k: np.array(v["aim"]).reshape(-1, 3) for k, v in f["ropes"].items() if k != name and k not in X and min(v["pull"]) > .995})
        return lines(X, list(X))
    w = Wire(name, frames[0])
    T, X = [], []
    was, calm = None, 0
    for f in frames:
        now = json.dumps(f["ropes"][name])
        calm = calm + 1 if now == was else 0
        was = now
        if calm < 12 or w.touched(f, lie(f)):
            x = w.go(f, lie(f))
        else:                                        # nobody touches it, so it stays as it is
            w.was = f
        if len(X) > 1 and np.abs(X[-1] - x).max() < .02 and np.abs(X[-2] - x).max() < .02:
            T[-1] = f["t"]
        else:
            T.append(f["t"])
            X.append(x.copy())
    out = {"t": T, "x": [np.round(q * 100).astype(int).ravel().tolist() for q in X]}
    S = {}
    if name == "encoder":
        end = (w.rod.x.copy(), w.rod.bent.copy(), w.was, w.had.copy())
        for way in (1, -1):
            w.rod.x, w.rod.bent, w.was, w.had = (q.copy() if hasattr(q, "shape") else q for q in end)
            for f in [f for f in swing if f["angle"] * way >= 0]:
                y = w.go(f, lie(f)) if f["angle"] else w.rod.x
                S[f["angle"]] = np.round(y * 100).astype(int).ravel().tolist()
    return name, out, S


def at(keys, shapes, k):
    i = int(np.clip(np.searchsorted(keys, k, side="right") - 1, 0, len(keys) - 1))
    j = min(i + 1, len(keys) - 1)
    u = 0 if i == j else np.clip((k - keys[i]) / (keys[j] - keys[i]), 0, 1)
    return ((1 - u) * np.array(shapes[i]) + u * np.array(shapes[j])).reshape(-1, 3) / 100


def check(job):
    f, X = job
    O, out = M.poses(f), []
    B = M.boxes(O)
    H = {k: (np.zeros(3), np.eye(3)) for k in M.PARTS}
    for a in f["moving"]:
        for b in O:
            if a not in O or b == a or (b in f["moving"] and b < a) or (B[a][0] > B[b][1]).any() or (B[b][0] > B[a][1]).any() or M.together(O[a], O[b]):
                continue
            key = tuple(sorted((a, b)))
            d, p = M.pair(a, b, O)
            fit = M.pair(*key, H)[0] if d > .3 else 0          # a press fit is as tight on its way in
            if d > max(.5, fit + .15):
                out.append((f["step"], a, b, float(d), f["t"], np.round(p, 0).tolist()))
    for name, x in X.items():
        g, r = DATA["ropes"][name]["gap"], DATA["ropes"][name]["r"]
        L = np.linalg.norm(np.diff(x, axis=0), axis=1)
        few = np.convolve(L, np.ones(4) / 4, "valid")               # over a centimetre: single links are too short to see
        if few.max() > 1.12 * g or L.max() > 1.5 * g:
            i = int(few.argmax())
            out.append((f["step"], name, "(stretched)", float(few.max() / g), f["t"], [i] + np.round(x[i], 0).tolist()))
        d = np.diff(x, axis=0) / (L[:, None] + 1e-9)
        turn = np.degrees(np.arccos(np.clip((d[1:] * d[:-1]).sum(1), -1, 1)))
        turn[:7] = turn[-9:] = 0
        if turn.max() > 100:
            i = int(turn.argmax()) + 1
            out.append((f["step"], name, "(kink) /100", float(turn.max() / 100), f["t"], [i] + np.round(x[i], 0).tolist()))
        m = np.empty((2 * len(x) - 1, 3))
        m[::2], m[1::2] = x, (x[1:] + x[:-1]) / 2
        end = np.minimum(np.arange(len(m)), np.arange(len(m))[::-1]) * g / 2 < 16
        # at home in the rig: checked there by check.py
        s = f["ropes"][name]
        home = (np.array(s["pull"]) > .995) & (np.linalg.norm(x - np.array(s["aim"]).reshape(-1, 3), axis=1) < .1)
        still = np.repeat(home, 2)[:-1] & np.r_[np.repeat(home[1:], 2), True][:len(m)]
        P = O
        deep, who = near(m.copy(), r, P, OWN.get(name, ()), end, False)
        deep[still] = 0
        for k in set(who) - {""}:
            i = max((i for i in range(len(m)) if who[i] == k), key=lambda i: deep[i])
            if deep[i] > .3:
                out.append((f["step"], name, k, float(deep[i]), f["t"], [i // 2] + np.round(m[i], 0).tolist()))
        if m[:, 2].min() < r - .2:
            out.append((f["step"], name, "(mat)", float(r - m[:, 2].min()), f["t"], []))
    for a, b in combinations(X, 2):
        u, v = X[a], X[b]
        if a[:3] == b[:3] == "gnd":                     # these meet in one sleeve at the jack
            u, v = u[7:], v[7:]
        d, _ = cKDTree(v).query(u)
        if d.min() > 4:
            continue
        by = DATA["ropes"][a]["r"] + DATA["ropes"][b]["r"] - d.min()
        if by > .35:
            out.append((f["step"], a, b, float(by), f["t"], np.round(u[d.argmin()], 0).tolist()))
    return out


def main():
    src, dst = sys.argv[1:3]
    DATA.update(json.loads(Path(src).read_text()))
    clock = time.time()
    M.load()
    print(f"loaded {time.time() - clock:.1f} s")
    F, S = DATA["frames"], DATA["swing"]
    with mp.get_context("fork").Pool(min(10, mp.cpu_count())) as pool:
        if "--check" not in sys.argv:
            ropes, swing = {}, {}
            only = [a[7:] for a in sys.argv if a.startswith("--only=")]         # the others as they are stored
            if only:
                D = json.loads(Path(dst).read_text())
                ropes, swing = D["ropes"], dict(zip(D["swing"]["angle"], D["swing"]["x"]))
            for group in [only] if only else ORDER:
                done = {k: v for k, v in ropes.items() if k not in group}
                for name, out, s in pool.imap(bake, [(k, done) for k in group]):
                    ropes[name] = out
                    swing.update(s)
                    print(f"{name} {time.time() - clock:.1f} s")
            angle = sorted(swing)
            Path(dst).write_text(json.dumps({"of": DATA["of"], "ropes": ropes, "swing": {"angle": angle, "x": [swing[a] for a in angle]}}, separators=(",", ":")))
        D = json.loads(Path(dst).read_text())
        jobs = []

        def shapes(f, enc=None):
            X = {k: np.array(v["aim"]).reshape(-1, 3) for k, v in f["ropes"].items()}
            for k, v in D["ropes"].items():
                X[k] = at(v["t"], v["x"], f["t"])
            if enc is not None:
                X["encoder"] = enc
            return X
        jobs += [(f, shapes(f)) for f in F]
        jobs += [(f, shapes(f, at(D["swing"]["angle"], D["swing"]["x"], f["angle"]))) for f in S]
        found = [x for part in pool.imap(check, jobs, 8) for x in part]
    worst = {}
    for step, a, b, d, t, p in found:
        w = worst.setdefault((step, a, b), [0, 0, None, 0])
        w[3] += 1
        if d > w[0]:
            w[:3] = [d, t, p]
    for (step, a, b), (d, t, p, c) in sorted(worst.items(), key=lambda q: -q[1][0]):
        print(f"{step:10s} {a:20s} {b:22s} {d:5.2f} at {t:5.2f} s {p} ({c})")
    print(f"{time.time() - clock:.1f} s, {len(jobs)} moments, {len(worst)} faults, {Path(dst).stat().st_size // 1024} kB")
    sys.exit(1 if worst else 0)


if __name__ == "__main__":
    main()
