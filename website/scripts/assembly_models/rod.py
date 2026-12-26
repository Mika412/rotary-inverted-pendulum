"""How a wire bends: copper that stays bent, in a jacket that springs back.

Units: mm, mN, so a bending stiffness is in mN mm2 (1e-9 N m2) and a moment in mN mm.

A wire is a chain of points. At every point the bending moment follows from the
curvature: stiff at first, as copper is; past its yield the copper gives way and
stays bent, and only the PVC still pushes back. The lie of the wire is the one of
least energy (bending, weight, contact, the hand that holds it), found with Newton's
method, moment after moment, so that it remembers how it was bent before.

Copper, soft as in hook-up wire: E = 117 GPa, flow stress 315 MPa * strain^0.54, and
worked a little by drawing, spooling and straightening (a strain of 0.15 behind it);
8.96 g/cm3. PVC jacket: E = 25 MPa, 1.35 g/cm3.
"""
from __future__ import annotations

from math import pi

import numpy as np
from scipy.linalg import solveh_banded

E_CU, K_CU, N_CU, WORKED, E_PVC = 117e3, 315., .54, .15, 25.          # MPa = 1e3 mN/mm2
RHO_CU, RHO_PVC, G = 8.96e-6, 1.35e-6, 9.81e3            # kg/mm3, mN/kg

# conductors that run together, copper strands in each, strand diameter, outside diameter (mm),
# and how much stiffer the lot is than its wires one by one, because they are twisted and rub
WIRES = {
    "encoder": (4, 1, .255, .62, 2.5),                        # four 30 AWG solid, twisted: the wire kit of the parts list
    "motor": (4, 7, .16, 1.25, 1),                          # four 26 AWG stranded, as on the cable of the motor
    "power": (1, 34, .18, 2.6, 1),                          # 18 AWG stranded
    "gnd": (1, 1, .405, 1.2, 1),                            # 26 AWG solid
}


class Material:
    """Bending of one cable: B before the copper yields, then H; the moment at which it yields; weight per mm."""

    def __init__(self, name: str):
        wires, strands, d, od, rub = WIRES[name.split("-")[0]]
        many = wires * rub
        a = d / 2
        t = np.linspace(0, pi / 2, 200)
        flow = lambda k: many * strands * 4 * a ** 3 * np.trapezoid(1e3 * K_CU * (WORKED + k * a * np.sin(t)) ** N_CU * np.sin(t) * np.cos(t) ** 2, t)   # moment of the yielded copper
        core = strands * pi * d ** 2 / 4 * 1.25                                                # a bundle has air in it
        jacket = many * 1e3 * E_PVC * (pi * od ** 4 / 64 - core ** 2 / (4 * pi))
        k1, k2 = .02, .2                                                                       # bends of 50 and of 5 mm radius
        copper = (flow(k2) - flow(k1)) / (k2 - k1)
        self.B = many * strands * 1e3 * E_CU * pi * d ** 4 / 64 + jacket
        self.H = copper + jacket
        self.H *= self.B / (self.B - self.H)                                                   # as a spring in line with B
        self.M = flow(k1) - copper * k1
        self.w = wires * G * (strands * pi * d ** 2 / 4 * RHO_CU + (pi * od ** 2 / 4 - core) * RHO_PVC)

    def __repr__(self):
        return f"B {self.B:.0f}  after yield {self.B * self.H / (self.B + self.H):.0f} mN mm2, yields at {self.M:.0f} mN mm (radius {self.B / self.M:.0f} mm), {self.w * 1e3 / 9.81:.1f} g/m"


STRETCH, TOUCH, DRAG = 3e4, 3e3, .06                     # mN; mN/mm; mN/mm: a little friction, so that nothing slides about by itself


def turn_of(a, b):
    """How the surroundings of every point have turned from shape a to shape b."""
    n = len(a)
    i = np.clip(np.arange(n)[:, None] + np.arange(-3, 4), 0, n - 1)
    A, C = a[i] - a[:, None], b[i] - b[:, None]
    H = np.einsum("nki,nkj->nij", C, A)
    # a straight piece says nothing about a turn about itself: then as little as possible
    s, t = a[np.minimum(np.arange(n) + 1, n - 1)] - a[np.maximum(np.arange(n) - 1, 0)], b[np.minimum(np.arange(n) + 1, n - 1)] - b[np.maximum(np.arange(n) - 1, 0)]
    s /= np.linalg.norm(s, axis=1)[:, None] + 1e-9
    t /= np.linalg.norm(t, axis=1)[:, None] + 1e-9
    v, c = np.cross(s, t), (s * t).sum(1)
    X = np.zeros((n, 3, 3))
    X[:, 0, 1], X[:, 0, 2], X[:, 1, 0], X[:, 1, 2], X[:, 2, 0], X[:, 2, 1] = -v[:, 2], v[:, 1], v[:, 2], -v[:, 0], -v[:, 1], v[:, 0]
    least = np.eye(3) + X + X @ X / np.maximum(1 + c, .05)[:, None, None]
    U, _, V = np.linalg.svd(H + .5 * least)
    U[:, :, 2] *= np.sign(np.linalg.det(U @ V))[:, None]
    return U @ V


class Rod:
    def __init__(self, x, gap: float, r: float, name: str, bent=1.):
        self.x, self.g, self.r, self.m = np.array(x, float), gap, r, Material(name)
        self.bent = self.curve(self.x) * bent                   # it was bent to this shape before

    def curve(self, x):
        k = np.zeros_like(x)
        k[1:-1] = (x[:-2] - 2 * x[1:-1] + x[2:]) / self.g ** 2
        return k

    def settle(self, fixed, goal, pull, aim, touch, turns=24, step=2., slow=0.):
        """fixed: which points are held, goal: where. pull (mN/mm) draws the others to aim, slow (mN/mm) keeps them where they were. touch(x): list of (i, share of i, normal, how deep)."""
        x, was, n, g, m = self.x.copy(), self.x, len(self.x), self.g, self.m
        x[fixed] = goal[fixed]
        I3, slow = np.eye(3), np.zeros(n) + slow

        def energy(y):
            e = self.curve(y) - old
            xi = m.B * e - m.H * old
            size = np.linalg.norm(xi, axis=1) + 1e-9
            d = xi / size[:, None] * (np.maximum(0, size - m.M) / (m.B + m.H))[:, None]
            E = g * (m.B / 2 * ((e - d) ** 2).sum() + m.H / 2 * ((old + d) ** 2).sum() + m.M * np.linalg.norm(d, axis=1).sum())
            E += STRETCH * g / 2 * ((np.linalg.norm(np.diff(y, axis=0), axis=1) / g - 1) ** 2).sum() + m.w * g * y[:, 2].sum()
            E += ((DRAG + slow)[:, None] * (y - was) ** 2 + pull[:, None] * (y - aim) ** 2).sum() / 2
            return E + sum(TOUCH / 2 * (deep ** 2).sum() for *_, deep in touch(y))

        for it in range(turns):
            D0, D1, D2, F = np.zeros((n, 3, 3)), np.zeros((n - 1, 3, 3)), np.zeros((n - 2, 3, 3)), np.zeros((n, 3))
            # bending
            if it in (0, 1, 2, 5, 9):                       # its set turns with it; between these looks that is held
                old = np.einsum("nij,nj->ni", turn_of(was, x), self.bent)
            k = self.curve(x)
            xi = m.B * (k - old) - m.H * old
            size = np.linalg.norm(xi, axis=1) + 1e-9
            u, over = xi / size[:, None], np.maximum(0, size - m.M)
            now = old + u * (over / (m.B + m.H))[:, None]
            M = (m.B * (k - now))[1:-1] / g
            share = (over / size)[1:-1]
            uu = np.einsum("ni,nj->nij", u[1:-1], u[1:-1])
            f = m.B / (m.B + m.H)
            C = m.B / g ** 3 * (I3 * (1 - f * share)[:, None, None] - f * (1 - share)[:, None, None] * uu * (over > 0)[1:-1, None, None])
            F[:-2] -= M
            F[1:-1] += 2 * M
            F[2:] -= M
            D0[:-2] += C
            D0[1:-1] += 4 * C
            D0[2:] += C
            D1[:-1] -= 2 * C
            D1[1:] -= 2 * C
            D2 += C
            # its length
            d = np.diff(x, axis=0)
            L = np.linalg.norm(d, axis=1) + 1e-9
            t = d / L[:, None]
            f = STRETCH * (L / g - 1)
            F[:-1] += f[:, None] * t
            F[1:] -= f[:, None] * t
            tt = np.einsum("ni,nj->nij", t, t)
            S = STRETCH / g * tt + np.maximum(f / L, 0)[:, None, None] * (I3 - tt)
            D0[:-1] += S
            D0[1:] += S
            D1 -= S
            # weight, friction, the hand
            F[:, 2] -= m.w * g
            F -= (DRAG + slow)[:, None] * (x - was) + pull[:, None] * (x - aim)
            D0 += (DRAG + slow + pull)[:, None, None] * I3
            # what it lies against
            for i, a, nrm, deep in touch(x):
                j = np.minimum(i + 1, n - 1)
                b = 1 - a
                np.add.at(F, i, (TOUCH * a * deep)[:, None] * nrm)
                np.add.at(F, j, (TOUCH * b * deep)[:, None] * nrm)
                nn = TOUCH * np.einsum("ni,nj->nij", nrm, nrm)
                np.add.at(D0, i, (a * a)[:, None, None] * nn)
                np.add.at(D0, j, (b * b)[:, None, None] * nn)
                k_ = i < n - 1
                np.add.at(D1, i[k_], (a * b)[k_, None, None] * nn[k_])
            D0[fixed] = I3
            F[fixed] = 0
            D1[fixed[:-1] | fixed[1:]] = 0
            D2[fixed[:-2] | fixed[2:]] = 0
            # the matrix, lower band
            ab = np.zeros((9, 3 * n))
            for p in range(3):
                for q in range(3):
                    if p >= q:
                        ab[p - q, q::3][:n] = D0[:, p, q]
                    ab[3 + p - q, q::3][:n - 1] = D1[:, q, p]
                    ab[6 + p - q, q::3][:n - 2] = D2[:, q, p]
            dx = solveh_banded(ab, F.ravel(), lower=True, check_finite=False).reshape(-1, 3)
            most = np.linalg.norm(dx, axis=1).max()
            by = min(1, step / (most + 1e-12))
            now = energy(x)
            for _ in range(6):                              # as far along as it really gets easier
                if energy(x + dx * by) <= now + 1e-9 * abs(now):
                    break
                by /= 2
            x += dx * by
            if most * by < .01 and it > 1:
                break
        old = np.einsum("nij,nj->ni", turn_of(was, x), self.bent)
        xi = m.B * (self.curve(x) - old) - m.H * old
        size = np.linalg.norm(xi, axis=1) + 1e-9
        self.bent = old + xi / size[:, None] * (np.maximum(0, size - m.M) / (m.B + m.H))[:, None]
        self.x = x
        return most


if __name__ == "__main__":
    for w in WIRES:
        print(f"{w:8s} {Material(w)}")
    # a piece held level at one end, let go: how far does its other end hang down, and how much of that stays?
    for w in WIRES:
        for long in (50, 100, 200):
            g, n = 2.5, int(long / 2.5) + 1
            rod = Rod(np.stack([np.arange(n) * g, np.zeros(n), np.zeros(n)], 1), g, .5, w)
            held = np.arange(n) < 2
            for _ in range(60):
                rod.settle(held, rod.x.copy(), np.zeros(n), rod.x, lambda x: [], 20)
            L = np.linalg.norm(np.diff(rod.x, axis=0), axis=1)
            print(f"{w:8s} {long:4d} mm level: tip hangs {-rod.x[-1, 2]:6.1f} mm, longest link {L.max() / g:.4f}")
