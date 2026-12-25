"""Cycles stills. Shots are named in shots.py-style dicts below; run several at once.

    uv run --no-project --python 3.13 --with bpy==5.3.1 --with numpy python render.py bay [--px 1200] [--spp 96]
"""
from __future__ import annotations

import argparse
import math
import sys
import time
from math import pi
from pathlib import Path

import bpy
from mathutils import Matrix, Vector as V

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dims as D
import lib
from lib import mat, plate, rrect, srgb

OUT = lib.HERE / "_out"
OUT.mkdir(exist_ok=True)


def gpu():
    p = bpy.context.preferences.addons["cycles"].preferences
    p.compute_device_type = "METAL"
    p.get_devices()
    for d in p.devices:
        d.use = d.type == "METAL"


def area(name, loc, look, size, power, colour=(1, 1, 1), shape="RECTANGLE", sy=None, spread=pi):
    l = bpy.data.lights.new(name, "AREA")
    l.energy, l.color, l.shape, l.size = power, colour, shape, size
    if shape == "RECTANGLE":
        l.size_y = sy or size
    l.spread = spread
    o = bpy.data.objects.new(name, l)
    bpy.context.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (V(look) - V(loc)).to_track_quat("-Z", "Y").to_euler()
    return o


def world(strength=.55, top="#f4f6f8", bottom="#aeb6bf"):
    w = bpy.data.worlds.new("w")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    tc, sep = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeSeparateXYZ")
    mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"
    mx.inputs["A"].default_value, mx.inputs["B"].default_value = srgb(bottom), srgb(top)
    mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = -.4; mr.inputs["From Max"].default_value = .7
    nt.links.new(tc.outputs["Generated"], sep.inputs[0]); nt.links.new(sep.outputs[2], mr.inputs["Value"])
    nt.links.new(mr.outputs[0], mx.inputs["Factor"]); nt.links.new(mx.outputs["Result"], nt.nodes["Background"].inputs[0])
    nt.nodes["Background"].inputs[1].default_value = strength


def studio(c=(0, 0, 40), k=1.0, warm=True):
    """Softbox key, long strip rim, weak fill, in mm-scaled watts."""
    c = V(c)
    s = 1.0e5 * k
    area("key", c + V((-170, -210, 300)), c, 190, 7.5 * s, (1, .965, .92) if warm else (1, 1, 1))
    area("rim", c + V((230, 190, 210)), c, 60, 5.0 * s, (.90, .95, 1), sy=280)
    area("fill", c + V((260, -230, 90)), c, 260, 1.6 * s, (.93, .96, 1))


def backdrop(z=0.0, colour="#e9ecef"):
    me = bpy.data.meshes.new("sweep")
    R, w, n = 260, 2600, 24
    prof = [(-1400, 0), (420, 0)] + [(420 + R * math.sin(pi / 2 * i / n), R - R * math.cos(pi / 2 * i / n)) for i in range(1, n + 1)] + [(420 + R, 1800)]
    vs = [(x, y, zz + z) for x in (-w, w) for y, zz in prof]
    m = len(prof)
    me.from_pydata(vs, [], [(i, i + 1, i + 1 + m, i + m) for i in range(m - 1)])
    o = bpy.data.objects.new("sweep", me)
    bpy.context.collection.objects.link(o)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.materials.append(mat("sweep_" + colour, colour, .55, spec=.35))
    return o


def camera(loc, look, lens=50, fstop=None, focus=None, up="Y", shift=(0, 0)):
    c = bpy.data.cameras.new("cam")
    c.lens, c.clip_end, c.clip_start = lens, 1e5, .5
    c.shift_x, c.shift_y = shift
    o = bpy.data.objects.new("cam", c)
    bpy.context.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (V(look) - V(loc)).to_track_quat("-Z", up).to_euler()
    if fstop:
        c.dof.use_dof = True
        c.dof.focus_distance = (V(focus or look) - V(loc)).length
        c.dof.aperture_fstop = fstop
    bpy.context.scene.camera = o
    return o


def render(name, px=1200, ratio=1.0, spp=96, exposure=0.0, look="None", transparent=False, bounces=10):
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "GPU"
    s.cycles.samples, s.cycles.use_adaptive_sampling, s.cycles.adaptive_threshold = spp, True, .02
    s.cycles.use_denoising = True
    s.cycles.max_bounces, s.cycles.transmission_bounces, s.cycles.transparent_max_bounces = bounces, 8, 12
    s.cycles.caustics_reflective = s.cycles.caustics_refractive = False
    s.cycles.sample_clamp_indirect = 6
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = px, int(px / ratio), 100
    s.render.film_transparent = transparent
    s.view_settings.view_transform = "Khronos PBR Neutral"
    s.view_settings.look = look
    s.view_settings.exposure = exposure
    s.render.image_settings.file_format = "PNG" if transparent else "JPEG"
    s.render.image_settings.quality = 93
    f = OUT / f"{name}.{'png' if transparent else 'jpg'}"
    s.render.filepath = str(f)
    t = time.time()
    bpy.ops.render.render(write_still=True)
    print("rendered", f, round(time.time() - t, 1), "s")


def hide(P, *ids):
    for i in ids:
        for k, o in P.items():
            if k == i or (i.endswith("*") and k.startswith(i[:-1])):
                o.hide_render = True


UPPER = ("lid", "bracket", "motor*", "arm", "pendulum", "as5600", "encoder-*", "bearing", "magnet", "coin", "coil-*", "enc-*")          # what the bay photos were taken without


def lit_world(k=.6):
    """A soft room with one bright window wall, so glossy beads and metal have something to reflect."""
    world(k, "#ffffff", "#8f98a3")


BOARD_WIRES = tuple(w["id"] for w in D.WIRES) + ("solder-side",)


def explode(P, k=1.0):
    """Spread every part along the direction it goes in. Loose looms are left out."""
    keep = set(BOARD_WIRES)
    move = {"feet": (0, 0, -26), "switch": (0, 40, 0), "jack": (0, 86, 0), "jack-nut": (0, 58, 0), "protoboard": (0, 0, 88), "sockets": (0, 0, 88), "modules": (0, 0, 122),
            "motor-heatsink": (0, 0, 138), "bracket": (0, 0, 158), "motor": (0, 0, 186), "lid": (0, 0, 236), "arm": (0, 0, 292),
            "bearing": (0, -30, 292), "as5600": (0, 0, 250), "pendulum": (0, -88, 292), "magnet": (0, -56, 292), "coin": (0, -116, 292)}
    group = {"nano": "modules", "driver": "modules", "motor-shaft": "motor", "motor-plug": "motor", "encoder-socket-power": "as5600", "encoder-socket-i2c": "as5600"}
    import wires as W
    looms = [n for n in P if n not in move and n not in group and (n.startswith(("power", "shrink", "spade", "sleeve", "gnd-board", "gnd-loop", "enc-", "coil-")))]
    for n, o in P.items():
        if n in looms:
            o.hide_render = True
            continue
        g = group.get(n) or ("feet" if n.startswith("foot") else "sockets" if n in keep or "socket" in n or n.startswith(("cap-", "header-")) else n)
        if g in move:
            o.matrix_world = Matrix.Translation(V(move[g]) * k) @ o.matrix_world


def main():
    import parts, wires
    a = argparse.ArgumentParser()
    a.add_argument("shot"); a.add_argument("--px", type=int, default=1100); a.add_argument("--spp", type=int, default=64)
    n = a.parse_args()
    lib.reset(); gpu()
    S = n.shot
    if S == "hero":
        th = -.12
        parts.DETAIL = .35
        P = parts.build(arm=th, swing=pi) | wires.build(arm=th)
        world(.5, "#ffffff", "#8d97a2"); backdrop(colour="#e4e7ea")
        k = 1e5
        area("key", (-270, -170, 330), (0, 0, 70), 140, 12 * k, (1, .97, .93))
        area("strip", (300, 190, 190), (0, 0, 70), 60, 8 * k, (.95, .975, 1), sy=300)
        area("back", (-60, 330, 280), (0, 0, 80), 280, 14 * k, (.96, .98, 1), sy=120)
        area("wall", (-120, 120, 520), (-160, 690, 260), 420, 26 * k, (.97, .98, 1))
        area("soft", (320, -330, 200), (0, 0, 60), 260, 6 * k)
        bpy.data.objects["sweep"].rotation_euler = (0, 0, math.radians(37))
        camera((392, -196, 214), (0, -12, 82), 74, fstop=9, focus=(20, -10, 90))
        render(S, n.px, 4 / 5, n.spp, exposure=.3)
    elif S == "exploded":
        parts.DETAIL = .4
        P = parts.build() | wires.build()
        explode(P)
        world(.7, "#ffffff", "#a3acb6"); backdrop(-60, "#e4e7ea")
        k = 1e5
        area("key", (-420, -380, 620), (0, 0, 210), 260, 34 * k, (1, .97, .93))
        area("strip", (460, -160, 330), (0, 0, 190), 90, 22 * k, (.95, .975, 1), sy=520)
        area("back", (-60, 380, 520), (0, 0, 200), 420, 26 * k, (.96, .98, 1), sy=160)
        camera((760, -700, 400), (0, -12, 190), 70)
        render(S, n.px, 3 / 4.6, n.spp)
    elif S in ("cables", "loop"):
        parts.DETAIL = .5
        P = parts.build(arm=-.25 if S == "loop" else 0) | wires.build(arm=-.25 if S == "loop" else 0)
        world(.75, "#ffffff", "#a3acb6"); backdrop(0, "#e4e7ea")
        k = 1e5
        area("key", (-230, -190, 340), (0, 0, 60), 150, 11 * k, (1, .97, .93))
        area("strip", (300, -60, 230), (0, 0, 50), 70, 8 * k, (.95, .975, 1), sy=260)
        if S == "cables":                         # everything the box, lid and arm hide
            hide(P, "base", "lid", "arm", "pendulum", "as5600", "encoder-*", "bearing", "magnet", "coin", "enc-*", "foot*")
            camera((-150, -300, 215), (-3, -4, 40), 74)
            render(S, n.px, 1.25, n.spp)
        else:
            area("low", (-260, 160, 150), (0, 20, 85), 120, 4 * k)
            bpy.data.objects["sweep"].rotation_euler = (0, 0, math.radians(120))
            camera((-190, 165, 205), (0, 14, 84), 92)
            render(S, n.px, 1.25, n.spp)
    elif S in ("step-motor", "step-driver"):
        parts.DETAIL = .5
        P = parts.build() | wires.build(motor_lift=66 if S == "step-motor" else 0)
        k = 1e5
        world(.62, "#ffffff", "#98a2ad")
        area("key", (-230, -190, 340), (0, 0, 60), 150, 12 * k, (1, .97, .93))
        area("strip", (300, 60, 230), (0, 0, 50), 70, 8 * k, (.95, .975, 1), sy=260)
        g = plate("catcher", rrect(900, 900), [], -1, 0 if S == "step-motor" else D.BOARD_Z - 3.2, mat("catch", "#ffffff", .8))
        g.is_shadow_catcher = True
        def lift(dz, *ids):
            for i in ids:
                P[i].matrix_world = Matrix.Translation((0, 0, dz)) @ P[i].matrix_world
        if S == "step-motor":
            hide(P, "lid", "arm", "pendulum", "as5600", "encoder-*", "bearing", "magnet", "coin", "enc-*", "foot*")
            lift(66, "bracket", "motor", "motor-shaft", "motor-plug", "motor-heatsink")
            camera((-215, -318, 372), (0, 0, 70), 72)
            render(S, n.px, 1.15, n.spp, transparent=True)
        else:
            hide(P, "base", *UPPER, "motor*", "jack*", "switch", "nano", "power*", "spade*", "sleeve*", "shrink*", "gnd-board", "gnd-loop*", "foot*")
            lift(17, "driver")
            camera((112, -84, 118), (-4, 12, 20), 60)
            render(S, n.px, 1.0, n.spp, transparent=True)
    elif S == "hero-back":
        P = parts.build(arm=.0, swing=pi) | wires.build()
        lit_world(.62); studio((0, 0, 60), 1.25); backdrop(colour="#dfe3e7")
        bpy.data.objects["key"].location = (190, 260, 300)
        bpy.data.objects["key"].rotation_euler = (V((0, 0, 60)) - V((190, 260, 300))).to_track_quat("-Z", "Y").to_euler()
        bpy.data.objects["sweep"].rotation_euler = (0, 0, pi)
        camera((-215, 330, 190), (0, 0, 74), 70)
        render(S, n.px, 4 / 5, n.spp)


if __name__ == "__main__":
    main()
