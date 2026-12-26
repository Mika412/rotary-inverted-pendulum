"""Write the rig for the website: geometry, materials, textures and the layout.

    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy --with scipy --with opencv-python-headless python export.py

public/assembly/rig.glb       every part and wire as a node named by its id, z up, metres
public/assembly/loom.json     the encoder cable at four stages of the build, 1/100 mm
public/assembly/*.webp        board artwork: _col colour, _orm (G roughness, B metal), _n normal
src/assembly/rig.json         materials, cables and the board's netlist

A wire carries its place along the route (0 to 1) in uv.x, so the viewer can draw
it on, and move one end while the other stays put.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bpy
from mathutils import Matrix
from scipy.spatial import cKDTree

import dims as D
import lib
import parts
import wires
from lib import TEX, V, join, smooth_path, tube

SITE = lib.REPO / "website"
OUT, DATA = SITE / "public" / "assembly", SITE / "src" / "assembly"

# cable: (route, what holds its start, what holds its end, start lets go over, end takes hold over)
CABLES = {
    "power-in": ("power-in", None, None, (0, 1), (0, 1)),
    "shrink-plus": ("power-in", None, None, (0, 1), (0, 1)),
    "power-switched": ("power-switched", "board", None, (.02, .55), (1, 2)),
    "shrink-minus": ("shrink-minus", None, "board", (1, 2), (.2, 2.2)),
    "gnd-board": ("gnd-board", None, "board", (1, 2), (.3, .97)),
    "gnd-loop-1": ("gnd-loop-1", None, "board", (1, 2), (.12, .80)),
    "gnd-loop-2": ("gnd-loop-2", None, "board", (1, 2), (.12, .80)),
    **{f"coil-{c}": (f"coil-{c}", "motor", None, (.004, .085), (1, 2)) for c in D.RIBBON},
}


LOOM_N = 240                                   # points along each wire of the encoder cable


def twist(mid, phase, start=0.0):
    """Four wires wound round a centre line; phase[j] is where wire j starts."""
    L, fr, R = wires.lengths(mid), lib.frames(mid), .72 * D.LOOM_OD
    return [[p + a * (R * np.cos(f + 2 * np.pi * s / 12)) + b * (R * np.sin(f + 2 * np.pi * s / 12)) for p, (_, a, b), s in zip(mid, fr, L)] for f in phase]


def fanned(wire, j, out):
    """The free end, spread so the four bare tips do not touch."""
    d = (wire[-1] - wire[-6]).normalized()
    a = wire[-1] + d * 6 + out * ((j - 1.5) * 2.2)
    return wire + smooth_path([wire[-1], a, a + d * 7 + out * ((j - 1.5) * 2.6)], .5)[1:]


def aligned(ws):
    """Resample four wires so that point i of each lies beside point i of the others: the cable then bends as one."""
    paths = [np.array([tuple(p) for p in w]) for w in ws]
    S = [np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))] for p in paths]
    fine = [np.arange(0, s[-1], .2) for s in S]
    pts = [np.stack([np.interp(f, s, p[:, k]) for k in range(3)], 1) for f, s, p in zip(fine, S, paths)]
    knots = [0, *range(36, LOOM_N - 30, 8), LOOM_N - 1]
    first = np.array(knots) / (LOOM_N - 1) * S[0][-1]
    out = []
    for f, s, p, q in zip(fine, S, paths, pts):
        at, last = [0.0], None
        for x in first[1:-1]:
            c = np.array([np.interp(x, S[0], paths[0][:, k]) for k in range(3)])
            guess = x * s[-1] / S[0][-1] if last is None else last + 8 / (LOOM_N - 1) * S[0][-1]
            near = np.abs(f - guess) < (18 if last is None else 4)
            near &= f > at[-1]
            last = f[near][np.argmin(np.linalg.norm(q[near] - c, axis=1))]
            at.append(last)
        t = np.interp(np.arange(LOOM_N), knots, [*at, s[-1]])
        out.append(np.stack([np.interp(t, s, p[:, k]) for k in range(3)], 1))
    return out


def loom(paths):
    """Where the encoder cable lies as the build goes on. The viewer moves it from one to the next."""
    names = ["vcc", "gnd", "scl", "sda"]
    home = [paths[f"enc-{n}"][0] for n in names]
    z = D.BOARD_Z - 2.6
    out = {"home": home}

    mid = smooth_path([V((-27.4, 21.5, 13.2)), V((-30.5, 26.5, 13.4)), V((-37, 33.0, 11.5)), V((-45, 38.0, z + .8)), V((-58, 39, z)), V((-72, 32, z)), V((-82, 18, z)), V((-86, 0, z)), V((-82, -16, z)), V((-72, -27, z)),
                       V((-60, -30, z)), V((-50, -26, z)), V((-47, -17, z + .2)), V((-52, -9, z + .6))], .6)
    tw = twist(mid, [2 * np.pi * j / 4 for j in range(4)])
    out["bench"] = []
    for j, n in enumerate(names):
        h = V(D.hole(D.ENCODER[n.upper()][0]))
        lead = smooth_path([h + V((0, 0, .3)), h + V((-.2, .3, 1.5)), h.lerp(tw[j][0], .5) + V((0, 0, 1.6)), tw[j][0], tw[j][3]], .5)[:-4]
        out["bench"].append(fanned(lead + tw[j], j, V((.45, .9, 0))))

    # the cable as finished, up to a height, then a free tail
    for name, z_cut, tail in (
        ("out", 44.0, [(-37.6, 36.6, 58), (-39.6, 35.4, 74), (-46.5, 33.6, 83.5), (-55.5, 31.0, 78), (-60.5, 28.5, 62), (-62.5, 26, 40), (-64, 22, 18), (-67, 14, 3.5), (-72, 2, -.6), (-74, -14, -1.0), (-70, -28, -1.0), (-60, -38, -1.0)]),
        ("lid", 81.0, [(-.4, 28.6, 88), (-4.5, 31.4, 95.5), (-13, 36.5, 97), (-22, 43.5, 90), (-28, 50, 74), (-31.5, 53.5, 52), (-34, 55.5, 28), (-38, 58, 8), (-46, 60.5, -.6), (-58, 59, -1.0), (-68, 52, -1.0)]),
    ):
        cut = [next(i for i, p in enumerate(w) if p.z > z_cut) for w in home]
        ends = [w[i] for w, i in zip(home, cut)]
        c = sum(ends, V((0, 0, 0))) / 4
        back = sum((w[i - 6] for w, i in zip(home, cut)), V((0, 0, 0))) / 4
        mid = smooth_path([back, c, *map(V, tail)], .5)
        k = min(range(len(mid)), key=lambda i: (mid[i] - c).length)
        mid = mid[k:]
        _, a, b = lib.frames(mid)[0]
        phase = [np.arctan2((e - c).dot(b), (e - c).dot(a)) for e in ends]
        tw = twist(mid, phase)
        out[name] = [fanned(w[:i] + t[2:], j, V((.5, .8, 0)) if name == "out" else V((.8, -.4, 0))) for j, (w, i, t) in enumerate(zip(home, cut, tw))]
    for k, ws in out.items():
        print("loom", k, [round(wires.lengths(w)[-1]) for w in ws])
    return {k: [np.round(w * 100).astype(int).ravel().tolist() for w in aligned(ws)] for k, ws in out.items()}


def along(o, path):
    """Overwrite uv.x with the place along the route."""
    p = np.array([tuple(q) for q in path])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    me = o.data
    co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get("co", co)
    _, i = cKDTree(p).query(co.reshape(-1, 3))
    t = (s / s[-1])[i]
    uv = me.uv_layers[0] if me.uv_layers else me.uv_layers.new(name="UVMap")
    li = np.empty(len(me.loops), int); me.loops.foreach_get("vertex_index", li)
    d = np.zeros(len(li) * 2); uv.data.foreach_get("uv", d)
    d = d.reshape(-1, 2); d[:, 0] = t[li]
    uv.data.foreach_set("uv", d.ravel())


def textures(stems, longest=2048):
    total = 0
    for stem, relief in stems.items():
        for suffix in ("col", "orm", "n"):
            src = TEX / f"{stem}_{'h' if suffix == 'n' else suffix}.png"
            if not src.exists() or (suffix == "n" and not relief):
                continue
            im = cv2.imread(str(src), cv2.IMREAD_GRAYSCALE if suffix == "n" else cv2.IMREAD_COLOR)
            k = min(1, (longest if suffix == "col" else longest / 2) / max(im.shape[:2]))
            if k < 1:
                im = cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
            if suffix == "n":
                h = cv2.GaussianBlur(im.astype(np.float32) / 255, (0, 0), .8)
                gx, gy = cv2.Sobel(h, cv2.CV_32F, 1, 0, ksize=3) / 8, cv2.Sobel(h, cv2.CV_32F, 0, 1, ksize=3) / 8
                s = 9.0
                n = np.dstack([np.ones_like(h), gy * s, -gx * s])          # BGR: z, y (down in the image, so + is up), x
                n /= np.linalg.norm(n, axis=2, keepdims=True)
                im = ((n * .5 + .5) * 255).astype(np.uint8)
            f = OUT / f"{stem}_{suffix}.webp"
            cv2.imwrite(str(f), im, [cv2.IMWRITE_WEBP_QUALITY, 88 if suffix == "col" else 80])
            total += f.stat().st_size
    return total


def main():
    lib.reset()
    lib.TUBE_TOL = .025
    OUT.mkdir(parents=True, exist_ok=True)
    paths, _ = wires.routes()
    P = parts.build()
    P["driver-drv8825"] = P.pop("driver")
    P["driver-tmc2209"] = parts.tmc2209()
    P["driver-tmc2209"].matrix_world = parts.driver_place()
    W = wires.build()
    for n in ("vcc", "gnd", "scl", "sda"):                # the viewer sweeps these itself: they move as the build goes on
        bpy.data.objects.remove(W.pop(f"enc-{n}"), do_unlink=True)
    alt = wires.fixed("tmc2209")
    W["solder-side-drv8825"] = W.pop("solder-side")
    W["solder-side-tmc2209"] = alt.pop("solder-side")
    for o in alt.values():
        bpy.data.objects.remove(o, do_unlink=True)
    for k, (route, *_) in CABLES.items():
        along(W[k], paths[route][0])
    for w in D.WIRES:
        along(W[w["id"]], paths[w["id"]][0])

    A = {**P, **W}
    tris = {}
    for k, o in A.items():
        o.name = o.data.name = k
        o.matrix_world = Matrix.Scale(.001, 4) @ o.matrix_world
        o.data.calc_loop_triangles()
        tris[k] = len(o.data.loop_triangles)
    keep = set(A.values())
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)
    used = {m.name for o in A.values() for m in o.data.materials if m}
    covers = {n: f"pvc_{D.ENCODER[n.upper()][1]}" for n in ("vcc", "gnd", "scl", "sda")}
    used |= set(covers.values())                           # the site sweeps the encoder cable itself
    for m in bpy.data.materials:                          # the site builds its own materials: ship names only
        m.use_nodes = False
    f = OUT / "rig.glb"
    bpy.ops.export_scene.gltf(filepath=str(f), export_format="GLB", export_yup=False, export_apply=False, export_animations=False, export_skins=False, export_morph=False, export_texcoords=True, export_normals=True,
                              export_materials="EXPORT", export_image_format="NONE", export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
                              export_draco_position_quantization=14, export_draco_normal_quantization=10, export_draco_texcoord_quantization=13)
    specs = {k: v for k, v in lib.SPECS.items() if k in used}
    tb = textures({s["tex"]: s["relief"] for s in specs.values() if "tex" in s})
    lengths = {n: round(wires.lengths(p)[-1]) for n, (p, _) in paths.items()}
    data = {
        "materials": specs,
        "cables": {k: {"start": a, "end": b, "lets": x, "takes": y} for k, (_, a, b, x, y) in CABLES.items()},
        "wires": [{"id": w["id"], "net": w["net"], "from": w["a"], "to": w["b"], "colour": w["colour"], "seen": w["seen"], "mm": lengths[w["id"]]} for w in D.WIRES],
        "bridges": {"both": D.BRIDGES, "drv8825": D.BRIDGES_DRV8825, "tmc2209": D.BRIDGES_TMC2209},
        "encoder": {n: {"hole": h, "colour": c, "mm": lengths[f"enc-{n.lower()}"]} for n, (h, c) in D.ENCODER.items()},
        "motor": D.COILS, "jack": D.JACK_LEADS,
        "board": [round(v, 3) for v in (*D.hole("A1"), D.PITCH)],
        "loom": {"radius": D.LOOM_OD / 2, "points": LOOM_N, "wires": ["vcc", "gnd", "scl", "sda"], "covers": covers},
        "mm": {"axis": [D.PEND_X, 0, D.AXIS_Z], "arm": D.ARM_Z, "armZero": D.ARM_ZERO, "seam": D.LID_Z, "floor": D.FLOOR_TOP},
    }
    DATA.mkdir(parents=True, exist_ok=True)
    (OUT / "loom.json").write_text(json.dumps(loom(paths), separators=(",", ":")))
    (DATA / "rig.json").write_text(json.dumps(data, indent=1) + "\n")
    print("rig.glb", round(f.stat().st_size / 1e6, 2), "MB; textures", round(tb / 1e6, 2), "MB;", sum(tris.values()), "triangles")
    for k, n in sorted(tris.items(), key=lambda q: -q[1])[:14]:
        print(f"  {k:22s}{n}")


if __name__ == "__main__":
    main()
