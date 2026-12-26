"""Board artwork, drawn as vectors and rasterised: soldermask, copper, pads, silkscreen.

Component and lettering positions were traced from rectified reference photos.
Each board writes <stem>_col.png (colour), <stem>_orm.png (R 1, G roughness,
B metalness) and <stem>_h.png (height).

    uv run --no-project --python 3.13 --with opencv-python-headless --with numpy --with pillow python art.py
"""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

import dims as D

TEX = Path(__file__).resolve().parent / "_tex"
TEX.mkdir(exist_ok=True)
SH = 4  # cv2 sub-pixel shift bits


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


class Art:
    """A board face, w x h mm, x right and y DOWN from the top-left corner."""

    def __init__(self, stem, w, h, ppm=48, base="#1a5fa0", rough=0.32, height=110):
        self.stem, self.w, self.h, self.s = stem, w, h, ppm * 2
        self.ppm = ppm
        shape = (int(round(h * self.s)), int(round(w * self.s)))
        self.col = np.full((*shape, 3), rgb(base), np.uint8)
        self.rough = np.full(shape, int(rough * 255), np.uint8)
        self.metal = np.zeros(shape, np.uint8)
        self.ht = np.full(shape, height, np.uint8)

    def _each(self, colour, rough, metal, height):
        if colour is not None:
            yield self.col, rgb(colour)
        if rough is not None:
            yield self.rough, int(rough * 255)
        if metal is not None:
            yield self.metal, int(metal * 255)
        if height is not None:
            yield self.ht, int(height)

    def _p(self, pts):
        return np.round(np.array(pts, float) * self.s * (1 << SH)).astype(np.int32)

    def poly(self, pts, colour=None, rough=None, metal=None, height=None):
        for im, c in self._each(colour, rough, metal, height):
            cv2.fillPoly(im, [self._p(pts)], c, cv2.LINE_AA, SH)

    def rect(self, cx, cy, w, h, ang=0.0, **k):
        a = np.radians(ang)
        r = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
        self.poly([(r @ np.array(q)) + (cx, cy) for q in ((-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2))], **k)

    def line(self, pts, w, colour=None, rough=None, metal=None, height=None, closed=False):
        for im, c in self._each(colour, rough, metal, height):
            cv2.polylines(im, [self._p(pts)], closed, c, max(1, int(round(w * self.s))), cv2.LINE_AA, SH)

    def disc(self, x, y, r, colour=None, rough=None, metal=None, height=None):
        for im, c in self._each(colour, rough, metal, height):
            cv2.circle(im, tuple(int(v) for v in self._p((x, y))), int(r * self.s * (1 << SH)), c, -1, cv2.LINE_AA, SH)

    def slot(self, x, y, w, h, **k):
        r = min(w, h) / 2
        if w >= h:
            self.rect(x, y, w - 2 * r, h, **k); self.disc(x - w / 2 + r, y, r, **k); self.disc(x + w / 2 - r, y, r, **k)
        else:
            self.rect(x, y, w, h - 2 * r, **k); self.disc(x, y - h / 2 + r, r, **k); self.disc(x, y + h / 2 - r, r, **k)

    def pad(self, x, y, r, hole=0.0, shape="disc", w=0, h=0):
        k = dict(colour="#d9dbdc", rough=0.24, metal=1.0, height=150)
        self.slot(x, y, w, h, **k) if shape == "slot" else self.disc(x, y, r, **k)
        if hole:
            self.disc(x, y, hole, colour="#20242a", rough=0.7, metal=0, height=60)

    def text(self, s, x, y, size, colour="#e9eef0", rot=0.0, w=0.15, font=cv2.FONT_HERSHEY_SIMPLEX, height=170, rough=0.55, sx=1.0):
        """Stroke-font text, like a board house plots. x,y = centre; size = cap height in mm."""
        fs = size * self.s / 21.0
        th = max(1, int(round(w * self.s)))
        (tw, tH), bl = cv2.getTextSize(s, font, fs, th)
        pad = th * 2 + 4
        m = np.zeros((tH + bl + 2 * pad, tw + 2 * pad), np.uint8)
        cv2.putText(m, s, (pad, pad + tH), font, fs, 255, th, cv2.LINE_AA)
        c = (pad + tw / 2, pad + tH / 2)
        a = np.radians(rot)
        R = np.array([[np.cos(a) * sx, -np.sin(a)], [np.sin(a) * sx, np.cos(a)]])
        t = np.array([x, y]) * self.s - R @ np.array(c)
        M = np.hstack([R, t[:, None]])
        al = cv2.warpAffine(m, M, (self.col.shape[1], self.col.shape[0]), flags=cv2.INTER_AREA).astype(np.float32) / 255
        for im, cc in self._each(colour, rough, 0.0, height):
            if im.ndim == 3:
                im[:] = (im * (1 - al[..., None]) + np.array(cc) * al[..., None]).astype(np.uint8)
            else:
                im[:] = (im * (1 - al) + cc * al).astype(np.uint8)

    def save(self, grain=2.0):
        size = (int(round(self.w * self.ppm)), int(round(self.h * self.ppm)))
        rng = np.random.default_rng(3)
        c = cv2.resize(self.col, size, interpolation=cv2.INTER_AREA).astype(np.float32)
        c += cv2.GaussianBlur(rng.normal(0, grain * 3, (*size[::-1], 1)).astype(np.float32), (0, 0), 1.2)[..., None]
        c = np.clip(c, 0, 255).astype(np.uint8)
        r, m, h = (cv2.resize(i, size, interpolation=cv2.INTER_AREA) for i in (self.rough, self.metal, self.ht))
        cv2.imwrite(str(TEX / f"{self.stem}_col.png"), c[..., ::-1])
        cv2.imwrite(str(TEX / f"{self.stem}_orm.png"), np.dstack([m, r, np.full_like(r, 255)]))
        cv2.imwrite(str(TEX / f"{self.stem}_h.png"), h)
        print(self.stem, size)


def protoboard():
    a = Art("protoboard", 60, 40, 44, base="#164f8e", rough=0.30)
    rng = np.random.default_rng(1)
    # x runs with the image: row 20 at the left, row 1 at the right; A at the top.
    X = lambda r: 30 + 9.5 * D.PITCH - D.PITCH * (r - 1)
    Y = lambda c: 20 - 6.5 * D.PITCH + D.PITCH * c
    for c in range(14):
        for r in range(1, 21):
            a.pad(X(r), Y(c), 0.92)
            a.disc(X(r), Y(c), 0.60, colour="#9a8f78", rough=0.3, metal=1.0, height=120)
    for i in range(12):
        for x in (1.62, 58.38):
            a.pad(x, 20 + (i - 5.5) * 2.70, 0, shape="slot", w=2.95, h=1.95)
    silk = dict(colour="#7fb6d8", w=0.11, size=1.05)
    for r in range(1, 21):
        a.text(str(r), X(r), 1.25, rot=90, sx=.9, **silk)
    for c, l in enumerate(D.COLS):
        for x in (3.95, 56.05):
            a.text(l, x, Y(c), rot=90, **silk)
    a.text("40*60MM", 30.4, 38.5, rot=180, colour="#c7dbe6", w=0.13, size=1.2)
    for x, y in ((1.47, 1.35), (58.53, 1.35), (1.47, 38.65), (58.53, 38.65)):
        a.disc(x, y, 1.02, colour="#0b2f5c", height=60)
    a.save()
    b = Art("protoboard_back", 60, 40, 36, base="#164f8e", rough=0.30)      # double-sided: the same pads, no lettering
    for c in range(14):
        for r in range(1, 21):
            b.pad(X(r), Y(c), 0.92)
            b.disc(X(r), Y(c), 0.60, colour="#9a8f78", rough=0.3, metal=1.0, height=120)
    for i in range(12):
        for x in (1.62, 58.38):
            b.pad(x, 20 + (i - 5.5) * 2.70, 0, shape="slot", w=2.95, h=1.95)
    b.save()


NANO_TRACES = [
    # (points mm, width) — traced from the rectified photo, tidied to 45 degrees
    ([(3.8, 1.4), (5.2, 2.6), (6.6, 2.6), (9.2, 5.2), (11.4, 7.4)], .2), ([(6.36, 1.4), (7.6, 2.9), (10.2, 5.5), (11.9, 7.0)], .2),
    ([(8.9, 1.4), (8.9, 2.6), (12.4, 6.1)], .2), ([(11.44, 1.4), (11.44, 2.8), (13.2, 4.6)], .2), ([(13.98, 1.4), (13.98, 2.4), (14.6, 3.6)], .2),
    ([(16.52, 1.4), (16.0, 3.0), (15.4, 3.9)], .2), ([(19.06, 1.4), (17.4, 3.0), (17.4, 4.0)], .2), ([(21.6, 1.4), (20.9, 2.7), (18.8, 2.7), (18.1, 4.4)], .2),
    ([(24.14, 1.4), (24.14, 5.6), (22.4, 7.3), (20.9, 7.3)], .2), ([(26.68, 1.4), (25.6, 2.5), (25.6, 5.0), (23.6, 7.0), (23.6, 7.9), (21.2, 7.9)], .2),
    ([(29.2, 1.4), (28.0, 2.6), (28.0, 4.4), (24.6, 7.8), (24.6, 8.6), (21.4, 8.6)], .2),
    ([(39.4, 1.4), (37.4, 3.4), (29.6, 3.4), (28.4, 4.6)], .2), ([(36.9, 1.4), (35.4, 2.9), (29.2, 2.9)], .2),
    ([(34.5, 5.8), (36.2, 5.8), (36.2, 4.4), (29.2, 4.4)], .2), ([(34.5, 8.0), (37.2, 8.0), (37.2, 9.2), (36.4, 9.8), (29.6, 9.8)], .2),
    ([(34.4, 10.3), (36.8, 10.3), (36.8, 11.4), (35.2, 13.4), (30.0, 13.4), (28.8, 12.4)], .2),
    ([(34.4, 12.5), (36.4, 12.5), (37.2, 11.6)], .2), ([(8.4, 6.4), (9.6, 7.6), (10.6, 8.6)], .16), ([(8.4, 8.2), (10.0, 8.2)], .16),
    ([(8.4, 9.8), (9.4, 9.8), (10.8, 11.2)], .16), ([(8.4, 11.4), (9.4, 12.4), (12.6, 12.4), (13.2, 13.0)], .16),
    ([(8.9, 16.6), (10.4, 15.1), (10.4, 14.0), (12.0, 12.4)], .2), ([(11.44, 16.6), (12.6, 15.2), (12.6, 13.8), (13.2, 13.2)], .2),
    ([(13.98, 16.6), (15.2, 15.2), (15.2, 14.6)], .2), ([(16.52, 16.6), (16.52, 14.4)], .2), ([(19.06, 16.6), (17.9, 15.2), (17.9, 14.3)], .2),
    ([(21.6, 16.6), (21.0, 15.6), (18.8, 13.4)], .2), ([(24.14, 16.6), (22.8, 15.3), (21.6, 15.3), (19.6, 13.3), (19.6, 12.6)], .2),
    ([(26.68, 16.6), (25.2, 15.0), (23.9, 13.6)], .2), ([(29.2, 16.6), (29.2, 15.6), (26.4, 14.2), (21.8, 14.2), (20.4, 12.8), (20.2, 11.8)], .2),
    ([(34.3, 16.6), (32.4, 14.4), (28.0, 14.4), (26.7, 13.2)], .2), ([(39.3, 6.8), (40.4, 8.0), (41.8, 9.3)], .2), ([(39.3, 11.9), (38.0, 10.6), (38.0, 8.6), (39.0, 7.4)], .2),
]
NANO_VIAS = [(9.2, 7.7), (10.0, 8.4), (8.7, 7.0), (10.2, 12.7), (11.3, 12.3), (11.0, 14.3), (13.4, 13.6), (15.4, 3.0), (17.0, 3.6), (21.8, 3.8), (20.7, 11.8), (21.8, 11.8),
             (24.3, 11.7), (24.5, 13.7), (30.2, 7.0), (29.6, 9.3), (30.4, 11.5), (37.2, 7.7), (36.7, 11.4), (36.6, 13.2), (33.1, 14.6), (41.4, 14.7)]


def nano():
    L, W = D.NANO_L, D.NANO_W
    a = Art("nano", L, W, 56, base="#1b5072", rough=0.30)
    for pts, w in NANO_TRACES:
        a.line(pts, w + 0.26, colour="#123f63", height=92)
    for pts, w in NANO_TRACES:
        a.line(pts, w, colour="#256b92", height=128)
    # copper pour shows lighter along the ICSP end
    a.poly([(38.2, 2.7), (42.9, 2.7), (42.9, 17.6), (34.6, 17.6), (37.4, 14.4)], colour="#20668c", height=126)
    for v in NANO_VIAS:
        a.disc(*v, 0.33, colour="#123f63"); a.disc(*v, 0.25, colour="#2f7aa0", height=135); a.disc(*v, 0.11, colour="#0a2b48", height=60)
    x0 = (L - 14 * D.PITCH) / 2
    for i in range(15):
        for y in (W / 2 - 7.62, W / 2 + 7.62):
            a.pad(x0 + D.PITCH * i, y, 0.93)
    for x in (1.28, L - 1.38):
        for y in (1.36, W - 1.36):
            a.disc(x, y, 1.0, colour="#0a2440")
    silk = dict(size=0.84, w=0.10, sx=.84)
    for i, t in enumerate(D.NANO_D):
        if i >= 2:
            a.text(t, x0 + D.PITCH * i, 3.12, **silk)
    for i, t in enumerate(D.NANO_A):
        if i >= 2:
            a.text(t, x0 + D.PITCH * i, 14.98, **silk)
    a.text("D12", 4.3, 4.05, rot=-90, size=.78, w=.12); a.text("D11", 5.25, 4.05, rot=-90, size=.78, w=.12)
    a.text("D13", 4.1, 14.7, rot=-90, size=.78, w=.12); a.text("3V3", 5.1, 14.7, rot=-90, size=.78, w=.12)
    a.text("NANO", 23.45, 9.1, rot=-90, size=1.15, w=.13, sx=1.05)
    for t, x, y in (("RX", 35.9, 5.85), ("TX", 35.9, 8.1), ("PWR", 36.45, 10.45), ("L", 35.4, 12.6)):
        a.text(t, x, y, size=1.05, w=.15)
    a.text("1", 41.9, 14.35, rot=90, size=.7, w=.12)
    w = "#e4ecee"
    a.line([(38.05, 5.62), (43.0, 5.62), (43.0, 13.4), (38.05, 13.4)], .13, colour=w, height=165, metal=0, rough=.55, closed=True)
    a.line([(43.0, 13.4), (42.9, 13.8), (40.9, 13.8), (40.9, 10.75), (43.0, 10.75)], .13, colour=w, height=165, metal=0, rough=.55)
    a.line([(41.1, 5.62), (41.1, 4.65), (43.1, 4.65)], .13, colour=w, height=165, metal=0, rough=.55)
    for x in (39.33, 41.83):
        for y in (6.8, 9.34, 11.88):
            a.pad(x, y, 0.93)
    # component land pads
    for y in (5.85, 8.05, 10.3, 12.5):
        for x in (29.75, 31.35, 32.55, 34.35):
            a.rect(x, y, .6, .95, colour="#cfd2d3", rough=.3, metal=1, height=140)
    a.rect(26.7, 4.35, .85, 1.3, colour="#cfd2d3", rough=.3, metal=1, height=140); a.rect(26.7, 13.3, .85, 1.3, colour="#cfd2d3", rough=.3, metal=1, height=140)
    a.line([(24.75, 5.75), (28.72, 5.75), (28.72, 12.15), (24.75, 12.15)], .12, colour=w, height=165, metal=0, closed=True)
    a.rect(8.15, 13.15, 2.0, .75, colour=w, rough=.55, metal=0, height=165)
    a.save()


# DRV8825 carrier, traced in the pixel frame of the reference crop, then mapped to mm.
def _d(px, py):
    return ((px - 145) / 82.95, D.DRV_W - (1232 - py) / 82.95)


def drv8825():
    L, W = D.DRV_L, D.DRV_W
    a = Art("drv8825", L, W, 80, base="#3a1d45", rough=0.27)
    cu = dict(colour="#7e2f70", height=128, rough=.26)
    P = lambda *q: [_d(*p) for p in q]
    areas = [
        P((165, 1190), (165, 1040), (255, 1040), (340, 1130), (380, 1200)), P((325, 995), (470, 995), (470, 1025), (865, 1025), (865, 1000), (1000, 1000), (1100, 1045), (1100, 1070), (1010, 1110), (1010, 1195), (965, 1195), (965, 1110), (795, 1110), (790, 1195), (750, 1195), (590, 1070), (590, 1195), (540, 1195), (540, 1090), (430, 1060), (380, 1060)),
        P((1355, 880), (1470, 1010), (1470, 1075), (1500, 1040), (1590, 1015), (1700, 1100), (1690, 1160), (1610, 1200), (1400, 1200), (1420, 1110), (1355, 1050)),
        P((1660, 1005), (1810, 1005), (1810, 1090), (1750, 1080)), P((1170, 790), (1330, 790), (1470, 930), (1470, 985), (1330, 845), (1170, 830)),
        P((1180, 720), (1440, 720), (1450, 800), (1520, 870), (1470, 870), (1370, 760), (1180, 760)), P((1180, 680), (1500, 680), (1500, 700), (1180, 700)),
        P((1175, 545), (1330, 545), (1410, 580), (1410, 630), (1350, 640), (1300, 605), (1175, 600)), P((1175, 510), (1530, 510), (1560, 530), (1175, 530)),
        P((1260, 355), (1370, 355), (1400, 400), (1395, 470), (1220, 480), (1185, 440), (1260, 420)), P((1290, 235), (1420, 235), (1420, 290), (1290, 290)),
        P((1180, 195), (1480, 195), (1480, 212), (1180, 212)), P((1180, 312), (1415, 312), (1415, 328), (1180, 328)), P((1510, 662), (1795, 650), (1795, 690), (1510, 680)),
        P((1430, 495), (1770, 495), (1770, 380), (1795, 330), (1795, 520), (1430, 515)), P((325, 160), (325, 20), (1130, 20), (1130, 160)),
        P((325, 200), (1130, 200), (1130, 980), (325, 980)),
    ]
    for p in areas:
        a.poly(p, colour="#2b1434", height=96)
        a.line(p, .18, colour="#2b1434", height=96, closed=True)
    for p in areas:
        a.poly(p, **cu)
    for pts in (((180, 190), (315, 185)), ((180, 190), (180, 290), (290, 305)), ((180, 960), (180, 510), (290, 420)), ((237, 700), (237, 830)), ((250, 480), (300, 430)), ((180, 950), (240, 1010))):
        a.line(P(*pts), .22, **cu)
    for v in ((1290, 380), (1345, 375), (1290, 435), (1345, 435), (1320, 570), (1380, 565), (1365, 610), (1145, 635), (200, 432), (1650, 1140), (1650, 1175)):
        x, y = _d(*v)
        a.disc(x, y, .2, colour="#97468a", height=135); a.disc(x, y, .1, colour="#1d0a29", height=60)
    a.line(P((465, 990), (465, 1018), (860, 1018), (860, 1000)), .16, colour="#ece6ee", height=165)
    x0 = (L - 7 * D.PITCH) / 2
    for i in range(8):
        for y in (W / 2 - 6.35, W / 2 + 6.35):
            a.disc(x0 + D.PITCH * i, y, 1.05, colour="#2b1434", height=96)
            a.pad(x0 + D.PITCH * i, y, 0.88)
    for (px, py), w, h in (((240, 230), .95, .8), ((240, 380), .95, .8), ((240, 540), .8, .7), ((240, 680), .8, .7), ((240, 850), .85, .8), ((240, 990), .85, .7), ((1220, 250), .85, .7), ((1220, 405), .85, .7),
                           ((1145, 880), .8, .95), ((1310, 880), .5, .95), ((1145, 1000), .8, .95), ((1310, 1000), .5, .95), ((1515, 590), 1.0, 1.35), ((1750, 590), .85, 1.35), ((1515, 755), 1.0, 1.35), ((1750, 755), .85, 1.35),
                           ((1515, 930), 1.0, 1.7), ((1800, 930), .5, 1.7)):
        a.rect(*_d(px, py), w, h, colour="#cfd0d2", rough=.3, metal=1, height=145)
    a.save()
    b = Art("drv8825_back", L, W, 40, base="#53255c", rough=.3)
    for i in range(8):
        for y in (W / 2 - 6.35, W / 2 + 6.35):
            b.pad(x0 + D.PITCH * i, y, .88)
    b.save()


def tmc2209():
    L, W = D.DRV_L, D.DRV_W
    a = Art("tmc2209", L, W, 80, base="#15171a", rough=0.34)
    # viewed like the DRV8825: motor side at the bottom, VMOT at the right
    a.poly([(3.2, 3.6), (13.0, 3.6), (13.0, 11.6), (3.2, 11.6)], colour="#1d2024", height=126)
    for i in range(5):
        a.line([(13.0, 4.4 + i * 1.5), (15.5, 4.4 + i * 1.5), (16.2 + i * .2, 5.0 + i * 1.4)], .2, colour="#23272c", height=130)
    x0 = (L - 7 * D.PITCH) / 2
    lab = dict(size=.72, w=.1, sx=.9)
    for i in range(8):
        k = 7 - i
        for y, side in ((W / 2 + 6.35, "motor"), (W / 2 - 6.35, "logic")):
            a.pad(x0 + D.PITCH * i, y, 0.88)
        t = {"VMOT": "VM", "GND2": "GND", "UART_TX": "TX", "UART_RX": "RX"}
        a.text(t.get(D.TMC2209["motor"][k], D.TMC2209["motor"][k]), x0 + D.PITCH * i, W - 2.75, **lab)
        a.text(t.get(D.TMC2209["logic"][k], D.TMC2209["logic"][k]), x0 + D.PITCH * i, 2.75, **lab)
    a.text("TMC2209", 1.35, W / 2, rot=-90, size=.95, w=.14)
    a.save()


def as5600():
    """Front (chip) face, seen from the tip with the lettering upright; x right."""
    w, h = D.AS5600["w"], D.AS5600["h"]
    a = Art("as5600", w, h, 60, base="#eef0ee", rough=0.33)
    ink = "#1b1d20"
    for pts in ([(4.65, 9.0), (7.5, 9.0), (8.6, 10.0)], [(18.35, 10.3), (16.5, 10.3), (14.6, 10.9)], [(18.35, 12.8), (16.0, 12.8), (14.6, 12.2)], [(8.1, 5.6), (8.1, 8.0), (9.0, 9.4)], [(11.5, 5.6), (11.5, 7.6)], [(14.9, 5.6), (14.9, 8.0)], [(8.1, 17.6), (8.1, 15.0)], [(11.5, 17.6), (11.5, 15.4)], [(14.9, 17.6), (14.9, 15.0)]):
        a.line(pts, .3, colour="#dfe3e0", height=128)
    for x in (3.55, w - 3.55):
        for y in (3.55, h - 3.55):
            a.disc(x, y, 2.25, colour="#e2e5e2"); a.disc(x, y, 1.85, colour="#30343a", height=60)
    for i, t in enumerate(("VCC", "OUT", "GND")):
        y = h / 2 - 2.54 + 2.54 * i
        a.pad(4.65, y, .9); a.text(t, 2.0, y, size=.85, w=.13, colour=ink)
    for i, t in enumerate(("DIR", "SCL", "SDA", "GPO")):
        y = h / 2 - 3.81 + 2.54 * i
        a.pad(18.35, y, .9); a.text(t, 21.0, y, size=.85, w=.13, colour=ink)
    a.line([(3.5, 7.7), (5.8, 7.7), (5.8, 15.3), (3.5, 15.3)], .12, colour=ink, closed=True); a.line([(17.2, 6.5), (19.5, 6.5), (19.5, 16.5), (17.2, 16.5)], .12, colour=ink, closed=True)
    for i, (t, u) in enumerate((("C1", "R3"), ("C2", "R2"), ("R1", "R4"))):
        x = 8.1 + 3.4 * i
        for y in (3.9, 5.5, 17.5, 19.1):
            a.rect(x, y, 1.0, .65, colour="#d3d5d6", metal=1, rough=.3, height=145)
        a.text(t, x, 2.3, size=.85, w=.13, colour=ink); a.text(u, x, 20.75, size=.85, w=.13, colour=ink)
    for i in range(4):
        for s in (-1, 1):
            a.rect(11.5 + s * 2.75, 9.6 + 1.27 * i, 1.5, .62, colour="#d3d5d6", metal=1, rough=.3, height=145)
    a.save()
    b = Art("as5600_back", w, h, 30, base="#eef0ee", rough=.33)
    for x in (3.55, w - 3.55):
        for y in (3.55, h - 3.55):
            b.disc(x, y, 1.85, colour="#30343a")
    b.save()


def chips():
    """Laser marking on the packages: subtle, slightly lighter than the resin."""
    a = Art("mcu", 7, 7, 90, base="#2a2b2d", rough=.52)
    ink = "#6d6f72"
    faint = "#404245"                                    # photo 08: the marking only shows when the light catches it
    a.disc(.95, .95, .42, colour="#1d1e20", height=90)
    a.text("ATMEL", 3.6, 2.0, size=.72, w=.09, colour=faint, height=112)
    for i, t in enumerate(("MEGA328P", "U-TH", "1520 7U4")):
        a.text(t, 3.6, 3.35 + i * 1.05, size=.62, w=.075, colour=faint, height=112)
    a.save(grain=5)
    a = Art("sensorchip", 4.9, 3.9, 90, base="#26272a", rough=.5)
    a.disc(.7, 3.2, .33, colour="#191a1c", height=90)
    a.text("AS5600", 2.6, 1.4, size=.62, w=.075, colour=ink, height=112); a.text("ASOM", 2.6, 2.55, size=.55, w=.07, colour=ink, height=112)
    a.save(grain=5)
    for stem, t in (("res102", "102"), ("res103", "103"), ("res152", "152"), ("resR100", "R100")):
        big = stem == "resR100"
        w, h = (2.0, 1.25) if big else (1.6, .8)
        a = Art(stem, w, h, 160, base="#17181a", rough=.38)
        a.text(t, w / 2, h / 2, size=.55 if big else .42, w=.075 if big else .06, colour="#eef0f0", height=130)
        a.save(grain=1)


def sleeve():
    """Electrolytic can wrap: u around the can, v up it."""
    c = np.pi * D.CAP_ELEC["d"]
    h = D.CAP_ELEC["h"]
    a = Art("capsleeve", c, h, 80, base="#111214", rough=.3)
    a.rect(c * .75, h / 2, 2.2, h, colour="#b9bcbf", height=120)
    for i in range(3):
        a.rect(c * .75, 1.4 + i * 2.1, .8, .26, colour="#111214")
    a.text("25V", c * .22, 2.6, size=1.15, w=.16, colour="#e8eaea"); a.text("22uF", c * .22, 4.5, size=1.15, w=.16, colour="#e8eaea")
    a.save(grain=1)


def motor():
    """The text laser-engraved on the motor's rear face, read off photo 0293: (text, baseline above the shaft, width, cap height), mm."""
    from PIL import Image, ImageDraw, ImageFont
    w, h, cy = 23.4, 15.0, 11.9
    a = Art("motor", w, h, 64, base="#131315", rough=.42, height=120)
    lines = (("Usongshine", 16.1, 22.2, 2.45), ("Stepping Motor", 12.9, 22.0, 2.3), ("Model:17HS4023", 9.15, 21.3, 2.3), ("LOT NO:240424", 5.9, 21.5, 2.3))
    faces = [("/System/Library/Fonts/Supplemental/Songti.ttc", 6), ("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 0)]
    face = next(((f, i) for f, i in faces if Path(f).exists()), None)
    for text, base, width, cap in lines:
        if not face:                                     # no serif face on this machine: plotted letters
            a.text(text, w / 2, h / 2 - (base - cy) - cap / 2, size=cap, w=.2, colour="#d9c6b4", font=cv2.FONT_HERSHEY_COMPLEX, height=90)
            continue
        f = ImageFont.truetype(face[0], 400, index=face[1])
        x0, y0, x1, y1 = f.getbbox("H")
        l, t, r, b = f.getbbox(text)
        im = Image.new("L", (r - l + 8, b - t + 8), 0)
        ImageDraw.Draw(im).text((4 - l, 4 - t), text, 255, font=f)
        m = np.array(im)
        sy, sx = cap * a.s / (y1 - y0), width * a.s / (r - l)
        x, y = (w - width) / 2 * a.s, (h / 2 - (base - cy)) * a.s - (y1 - t + 4) * sy
        al = cv2.warpAffine(m, np.array([[sx, 0, x], [0, sy, y]]), (a.col.shape[1], a.col.shape[0]), flags=cv2.INTER_AREA).astype(np.float32) / 255
        for img, c in a._each("#d9c6b4", .55, .3, 80):
            k = al[..., None] if img.ndim == 3 else al
            img[:] = (img * (1 - k) + np.array(c) * k).astype(np.uint8)
    a.save(grain=1.5)


def coin():
    """A plain 2p-sized disc: rim, beading and a numeral. Not a reproduction of the coin's design."""
    d = D.COIN["d"]
    a = Art("coin", d, d, 40, base="#8a4b2a", rough=.34, height=110)
    a.metal[:] = 255
    a.disc(d / 2, d / 2, d / 2 - .1, colour="#c98d62", height=170); a.disc(d / 2, d / 2, d / 2 - .9, colour="#8a4b2a", height=110)
    for i in range(96):
        t = 2 * np.pi * i / 96
        a.disc(d / 2 + np.cos(t) * (d / 2 - 1.5), d / 2 + np.sin(t) * (d / 2 - 1.5), .22, colour="#c98d62", height=150)
    a.text("2", d / 2, d / 2, size=13, w=2.0, colour="#cf9468", height=165, rough=.3)
    a.metal[:] = 255
    a.save(grain=3)


if __name__ == "__main__":
    for f in (protoboard, nano, drv8825, tmc2209, as5600, chips, sleeve, motor, coin):
        f()
