"""Write the rig for the website: geometry, materials, textures, wires and the layout.

    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy --with scipy --with opencv-python-headless python export.py

public/assembly/rig.glb       every rigid part as a node named by its id, z up, metres, where it ends up
public/assembly/wires.json    the centre line of every wire where it ends up, 1/100 mm
public/assembly/*.webp        board artwork: _col colour, _orm (G roughness, B metal), _n normal
src/assembly/rig.json         materials, sizes and the board's netlist

The site sweeps the wires and grows the solder joints itself, because both move.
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

import dims as D
import lib
import parts
import tools
import wires
from lib import TEX, join, tube

SITE = lib.REPO / "website"
OUT, DATA = SITE / "public" / "assembly", SITE / "src" / "assembly"
DROP = ("power-in", "power-switched", "shrink-plus", "shrink-minus", "gnd-board", "gnd-loop-1", "gnd-loop-2", "solder-side")


def arr(path):
    return np.array([tuple(p) for p in path])


def arc(p):
    return np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]


def even(p, n):
    """n points at equal distances."""
    s = arc(p)
    t = np.linspace(0, s[-1], n)
    return np.stack([np.interp(t, s, p[:, k]) for k in range(3)], 1)


def aligned(ws, n):
    """Resample wires that run together so that point i of each lies beside point i of the others."""
    P = [arr(w) for w in ws]
    S = [arc(p) for p in P]
    fine = [np.arange(0, s[-1], .2) for s in S]
    pts = [np.stack([np.interp(f, s, p[:, k]) for k in range(3)], 1) for f, s, p in zip(fine, S, P)]
    knots = [0, *range(36, n - 30, 8), n - 1]
    first = np.array(knots) / (n - 1) * S[0][-1]
    out = []
    for f, s, p, q in zip(fine, S, P, pts):
        at, last = [0.0], None
        for x in first[1:-1]:
            c = np.array([np.interp(x, S[0], P[0][:, k]) for k in range(3)])
            guess = x * s[-1] / S[0][-1] if last is None else last + 8 / (n - 1) * S[0][-1]
            near = np.abs(f - guess) < (18 if last is None else 4)
            near &= f > at[-1]
            last = f[near][np.argmin(np.linalg.norm(q[near] - c, axis=1))]
            at.append(last)
        t = np.interp(np.arange(n), knots, [*at, s[-1]])
        out.append(np.stack([np.interp(t, s, p[:, k]) for k in range(3)], 1))
    return out


def ribbon(paths, runs, a, b, n):
    """The motor cable between two of its own points; None runs to that end."""
    out = []
    for c in D.RIBBON:
        p, r = arr(paths[f"coil-{c}"][0]), runs[f"coil-{c}"]
        i, j = (r.hank[0] if x == "in" else r.hank[1] if x == "out" else x for x in (a, b))
        if a is None:                                     # plug to ribbon: the loose part has its own length per wire
            k = round(n * .45)
            out.append(np.r_[even(p[:r.first + 1], k)[:-1], even(p[r.first:j + 1], n - k + 1)])
        else:
            out.append(even(p[i:None if b is None else j + 1], n))
    return out


def cables(paths, runs):
    """Every wire that hangs free at some moment: [(material, radius, points)] in the order they run together."""
    P = {k: arr(v[0]) for k, v in paths.items()}
    gp = P["shrink-minus"]
    out = {
        "power-in": [("pvc_red_p", D.POWER_OD / 2, even(P["power-in"], 120))],
        "power-switched": [("pvc_black_p", D.POWER_OD / 2, even(P["power-switched"], 120))],
        "encoder": [(f"pvc_{D.ENCODER[n][1]}", D.LOOM_OD / 2, p) for n, p in zip(("VCC", "GND", "SCL", "SDA"), aligned([paths[f"enc-{n}"][0] for n in ("vcc", "gnd", "scl", "sda")], 300))],
    }
    # the three ground leads run together inside the sleeve, up to the jack
    for k, name in enumerate(("gnd-board", "gnd-loop-1", "gnd-loop-2")):
        a = 2 * np.pi * k / 3
        off = np.array([.62 * np.cos(a), 0, .62 * np.sin(a)])
        stop = int(np.argmin(np.linalg.norm(gp - P[name][0], axis=1)))
        s = arc(gp)
        lead = gp[:max(2, stop)] + off * np.clip(s[:max(2, stop)] / 7, .35, 1)[:, None]
        w = np.r_[lead, P[name][2:]]
        out[name] = [("pvc_black", D.THIN_OD / 2, even(w, 90))]
    out["motor-a"] = [(f"ribbon_{c}", wires.RIBBON_OD / 2, p) for c, p in zip(D.RIBBON, ribbon(paths, runs, None, "in", 130))]
    out["motor-b"] = [(f"ribbon_{c}", wires.RIBBON_OD / 2, p) for c, p in zip(D.RIBBON, ribbon(paths, runs, "out", None, 90))]
    return out


def bounds(o):
    v = np.empty(len(o.data.vertices) * 3)
    o.data.vertices.foreach_get("co", v)
    M = np.array(o.matrix_world)
    p = v.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
    return [round(float(x), 2) for x in (*p.min(0), *p.max(0))]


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
    paths, runs = wires.routes()
    P = parts.build()
    P["driver-drv8825"] = P.pop("driver")
    P["driver-tmc2209"] = parts.tmc2209()
    P["driver-tmc2209"].matrix_world = parts.driver_place()
    W = wires.build()
    swept = [*DROP, *(w["id"] for w in D.WIRES), *(f"enc-{n.lower()}" for n in D.ENCODER), *(f"coil-{c}" for c in D.RIBBON)]
    for n in swept:                                       # the site draws these
        bpy.data.objects.remove(W.pop(n), do_unlink=True)
    laps = []
    for c in D.RIBBON:                                    # the tied part of the motor cable does not move by itself
        i, j = runs[f"coil-{c}"].hank
        laps.append(tube(f"lap-{c}", paths[f"coil-{c}"][0][i:j + 1], wires.RIBBON_OD / 2, bpy.data.materials[f"ribbon_{c}"], 10))
    W["hank"] = join("hank", [*laps, W.pop("coil-tie")])

    A = {**P, **W, **tools.build()}
    tris, size = {}, {}
    bpy.context.view_layer.update()
    for k, o in A.items():
        size[k] = bounds(o)
        o.name = o.data.name = k
        o.matrix_world = Matrix.Scale(.001, 4) @ o.matrix_world
        o.data.calc_loop_triangles()
        tris[k] = len(o.data.loop_triangles)
    keep = set(A.values())
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)
    ropes = cables(paths, runs)
    used = {m.name for o in A.values() for m in o.data.materials if m}
    used |= {m for r in ropes.values() for m, *_ in r} | {f"pvc_{w['colour']}" for w in D.WIRES} | {"tin", "solder", "shrink_red", "shrink_black"}
    missing = used - set(lib.SPECS)
    assert not missing, missing
    for m in bpy.data.materials:                          # the site builds its own materials: ship names only
        m.use_nodes = False
    f = OUT / "rig.glb"
    bpy.ops.export_scene.gltf(filepath=str(f), export_format="GLB", export_yup=False, export_apply=False, export_animations=False, export_skins=False, export_morph=False, export_texcoords=True, export_normals=True,
                              export_materials="EXPORT", export_image_format="NONE", export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
                              export_draco_position_quantization=14, export_draco_normal_quantization=10, export_draco_texcoord_quantization=13)
    specs = {k: v for k, v in lib.SPECS.items() if k in used}
    tb = textures({s["tex"]: s["relief"] for s in specs.values() if "tex" in s})
    ints = lambda p: np.round(p * 100).astype(int).ravel().tolist()
    (OUT / "wires.json").write_text(json.dumps({
        "board": {w["id"]: {"cover": f"pvc_{w['colour']}", "r": D.HOOKUP_OD / 2, "core": .27, "bare": 1.75, "at": ints(even(arr(paths[w["id"]][0]), 72))} for w in D.WIRES},
        "ropes": {k: [{"cover": m, "r": r, "at": ints(p)} for m, r, p in v] for k, v in ropes.items()},
    }, separators=(",", ":")))
    mm = lambda n: round(wires.lengths(paths[n][0])[-1])
    data = {
        "materials": specs,
        "size": size,
        "wires": [{"id": w["id"], "net": w["net"], "from": w["a"], "to": w["b"], "colour": w["colour"], "seen": w["seen"], "mm": mm(w["id"])} for w in D.WIRES],
        "bridges": {"both": D.BRIDGES, "drv8825": D.BRIDGES_DRV8825, "tmc2209": D.BRIDGES_TMC2209},
        "encoder": {n: {"hole": h, "colour": c, "mm": mm(f"enc-{n.lower()}"), "tab": [round(v, 3) for v in (parts.arm_frame() @ lib.V(wires.enc_end(n)))]} for n, (h, c) in D.ENCODER.items()},
        "motor": D.COILS, "jack": D.JACK_LEADS,
        "board": [round(v, 3) for v in (*D.hole("A1"), D.PITCH)],
        "mm": {"axis": [D.PEND_X, 0, D.AXIS_Z], "arm": D.ARM_Z, "armZero": D.ARM_ZERO, "seam": D.LID_Z, "floor": D.FLOOR_TOP, "wall": [D.WALL_IN, D.WALL_OUT], "pcb": D.PCB_T, "boss": D.LID_BOSS, "ledge": D.PLATE_Z,
               "jack": [D.BACK_PANEL["jack"][0], D.JACK["seat_y"], D.BACK_PANEL["jack"][1]], "switch": [D.BACK_PANEL["switch"][0], D.WALL_OUT, D.BACK_PANEL["switch"][1]], "usb": D.BACK_PANEL["usb"], "hold": tools.HOLD_Z},
    }
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / "rig.json").write_text(json.dumps(data, indent=1) + "\n")
    print("rig.glb", round(f.stat().st_size / 1e6, 2), "MB; textures", round(tb / 1e6, 2), "MB;", sum(tris.values()), "triangles; wires", round((OUT / "wires.json").stat().st_size / 1e3), "kB")
    for k, n in sorted(tris.items(), key=lambda q: -q[1])[:14]:
        print(f"  {k:22s}{n}")


if __name__ == "__main__":
    main()
