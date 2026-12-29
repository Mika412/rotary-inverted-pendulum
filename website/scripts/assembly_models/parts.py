"""Every part of the rig, each built in its own frame and then placed in the world.

`build(driver)` returns {part id: object}. Object data stays in the part's own
frame and `matrix_world` holds the placement, so export.py can write both.
"""
from __future__ import annotations

import math
from math import pi

import bpy
from mathutils import Matrix, Vector

import dims as D
from lib import (V, bake, bevel, boolean, box, circle, cyl, join, lathe, mat, obj, plate, rrect, smooth_path, srgb, stl,
                 tex_mat, tube)

T = Matrix.Translation


def R(deg, axis="Z"):
    return Matrix.Rotation(math.radians(deg), 4, axis)


# --- shared finishes ----------------------------------------------------------
def gold(): return mat("gold", "#d9b364", .28, 1.0)
def tin(): return mat("tin", "#c9ccce", .27, 1.0)
def solder(): return mat("solder", "#d0d3d5", .34, 1.0, bump=(.45, .05))
def steel(): return mat("steel", "#b4b6b8", .24, 1.0, rough_noise=.06)
def black_plastic(): return mat("black_plastic", "#141416", .46, bump=(.12, .003))
def header_black(): return mat("header_black", "#121214", .40, bump=(.2, .004))
def void(): return mat("void", "#040404", .9)
def alu(): return mat("alu", "#dfe2e5", .30, 1.0, rough_noise=.08)
def ceramic(): return mat("ceramic_cap", "#a98b5f", .45)
def cap_orange(): return mat("cap_orange", "#c98a45", .42)


DETAIL = 1.0      # how strongly single beads show: 1 close up, less from across the room


# --- printed material ------------------------------------------------------------
def printed(name, colour, *, absorb=None, rim=None, up=None, layer=.2, raster=.45, trans=0.0, sss=.3, scale=1.5, rough=.36, aniso=.55, streak=.10, emit=0.0, relief=.03, gloss=.5, vary=1.6):
    """FDM plastic: horizontal beads that vary one from the next, 45-degree raster on flat faces.

    The beads are what make a real print read as a print: each layer has its own
    gloss, so a highlight breaks into fine horizontal lines and smears vertically.
    """
    from lib import _MATS, SPECS
    if name in _MATS:
        return _MATS[name]
    SPECS[name] = dict(colour=colour, rough=rough, metal=0, trans=trans, sss=sss, printed=dict(layer=layer, raster=raster, up=up or "z", rim=rim or 0), absorb=absorb)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes, nt.links
    b = N["Principled BSDF"]
    c = srgb(colour)
    for k, v in {"Subsurface Weight": sss, "Subsurface Radius": tuple(.35 + .65 * x for x in c[:3]), "Subsurface Scale": scale, "Transmission Weight": trans,
                 "IOR": 1.5, "Specular IOR Level": gloss}.items():
        b.inputs[k].default_value = v
    if emit:
        b.inputs["Emission Color"].default_value = c
        b.inputs["Emission Strength"].default_value = emit
    tc = N.new("ShaderNodeTexCoord")
    sep, nrm = N.new("ShaderNodeSeparateXYZ"), N.new("ShaderNodeSeparateXYZ")
    obj_, nor_ = tc.outputs["Object"], tc.outputs["Normal"]
    if up == "y":                                 # printed lying down: swap so "z" below means the printer's z
        def swap(v):
            a, c_ = N.new("ShaderNodeSeparateXYZ"), N.new("ShaderNodeCombineXYZ")
            L.new(v, a.inputs[0])
            for i, j in ((0, 0), (2, 1), (1, 2)):
                L.new(a.outputs[i], c_.inputs[j])
            return c_.outputs[0]
        obj_, nor_ = swap(obj_), swap(nor_)
    L.new(obj_, sep.inputs[0]); L.new(nor_, nrm.inputs[0])

    def M(op, a, b_=None):
        n = N.new("ShaderNodeMath")
        n.operation = op
        for i, v in enumerate((a, b_)):
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            elif v is not None:
                L.new(v, n.inputs[i])
        return n.outputs[0]

    diag = N.new("ShaderNodeCombineXYZ")          # (across, along) the 45-degree raster
    across = M("MULTIPLY", M("ADD", sep.outputs[0], sep.outputs[1]), .70711)
    if rim:                                       # the box's narrow top edge is laid as perimeters, not raster
        top = M("GREATER_THAN", sep.outputs[2], rim)
        across = M("ADD", M("MULTIPLY", across, M("SUBTRACT", 1.0, top)), M("MULTIPLY", M("MAXIMUM", M("ABSOLUTE", sep.outputs[0]), M("ABSOLUTE", sep.outputs[1])), top))
    L.new(across, diag.inputs[0])
    L.new(M("MULTIPLY", M("SUBTRACT", sep.outputs[0], sep.outputs[1]), .70711), diag.inputs[1])

    def noise(sx, sy, sz, detail=2.0, src=None):
        mp, n = N.new("ShaderNodeMapping"), N.new("ShaderNodeTexNoise")
        mp.inputs["Scale"].default_value = (sx, sy, sz)
        n.inputs["Scale"].default_value = 1.0
        n.inputs["Detail"].default_value = detail
        L.new(src or obj_, mp.inputs[0]); L.new(mp.outputs[0], n.inputs["Vector"])
        return n.outputs["Fac"]

    flat = M("GREATER_THAN", M("ABSOLUTE", nrm.outputs[2]), .95)
    wall = M("SUBTRACT", 1.0, flat)
    ridge = lambda q, p: M("POWER", M("ABSOLUTE", M("SINE", M("MULTIPLY", q, pi / p))), .55)
    beads = noise(.05, .05, 1 / (layer * 1.1), 1.0)                       # one value per layer, drifting along it
    swath = M("ADD", M("MULTIPLY", M("SUBTRACT", noise(1 / (raster * 1.1), .06, 0, 1.0, diag.outputs[0]), .5), .45), .5)   # one value per raster line
    var = M("ADD", M("MULTIPLY", beads, wall), M("MULTIPLY", swath, flat))
    fine = M("ADD", M("MULTIPLY", ridge(sep.outputs[2], layer), wall),
             M("MULTIPLY", ridge(across, raster), flat))
    h = M("ADD", M("MULTIPLY", fine, .55), M("MULTIPLY", var, vary * DETAIL))
    bp = N.new("ShaderNodeBump")
    bp.inputs["Distance"].default_value = relief
    L.new(h, bp.inputs["Height"]); L.new(bp.outputs[0], b.inputs["Normal"])
    mr = N.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = .3, .7
    mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = max(.08, rough - .07), rough + .10
    L.new(var, mr.inputs["Value"]); L.new(mr.outputs[0], b.inputs["Roughness"])
    tg = N.new("ShaderNodeTangent")
    tg.direction_type, tg.axis = "RADIAL", "Y" if up == "y" else "Z"
    L.new(tg.outputs[0], b.inputs["Tangent"]); L.new(M("MULTIPLY", wall, aniso), b.inputs["Anisotropic"])
    mix = N.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["A"].default_value = tuple(x * (1 - streak * 1.6) for x in c[:3]) + (1,)
    mix.inputs["B"].default_value = tuple(min(1, x * (1 + streak) + streak * .12) for x in c[:3]) + (1,)
    L.new(M("ADD", M("MULTIPLY", var, .6), M("MULTIPLY", noise(.12, .12, .3), .4)), mix.inputs["Factor"])
    L.new(mix.outputs["Result"], b.inputs["Base Color"])
    if absorb:                                    # deeper colour where the plastic is thicker
        v = N.new("ShaderNodeVolumeAbsorption")
        v.inputs["Color"].default_value, v.inputs["Density"].default_value = srgb(absorb[0]), absorb[1]
        L.new(v.outputs[0], N["Material Output"].inputs["Volume"])
    _MATS[name] = m
    return m


# The photos show a clear blue PLA: the yellow bracket glows through the wall, pockets inside show as
# paler or darker patches, and far things blur out. So most of the light goes through, roughly.
SHELL = dict(sss=.30, scale=2.4, rough=.20, streak=.03, aniso=.6, gloss=.75, vary=.55)
def blue(): return printed("pla_blue", "#a8d0f3", absorb=("#3f88e6", .052), trans=.70, relief=.016, rim=69.5, **SHELL)
def blue_arm(): return printed("pla_blue_arm", "#9accf5", absorb=("#5c9bee", .026), trans=.52, relief=.016, **SHELL)          # hollow print, solid mesh: less tint through it
NEON = dict(sss=.4, scale=1.4, rough=.38, streak=.03, aniso=.3, emit=.05, relief=.012, vary=.4)
def neon(): return printed("pla_neon", "#d2e600", **NEON)
def neon_flat(): return printed("pla_neon_flat", "#d2e600", up="y", **NEON)


# --- small helpers -----------------------------------------------------------------
def dome(x, y, z, r=.9, h=.75, material=None):
    p = [(0, h)] + [(r * math.sin(t), h * math.cos(t) ** 1.0) for t in (pi / 2 * i / 6 for i in range(1, 7))]
    p = [(0, h), (r * .30, h * .97), (r * .52, h * .78), (r * .72, h * .45), (r * .9, h * .14), (r, 0)]
    return lathe("solder", p, material or solder(), 18, loc=(x, y, z))


def pin(x, y, z0, z1, w=.64, material=None):
    return box("pin", (w, w, z1 - z0), (x, y, (z0 + z1) / 2), material or gold(), .08, 1)


def chip_part(name, cx, cy, z, l, w, h, body, rot=0.0, cap=.32, term=None):
    """0603-style passive: ceramic body between two metal caps."""
    a = box(name, (l - 2 * cap, w * .97, h * .96), (0, 0, h / 2), body, .03, 1)
    t = [box(name, (cap, w, h), (s * (l - cap) / 2, 0, h / 2), term or tin(), .06, 2) for s in (-1, 1)]
    o = join(name, [a, *t])
    return bake(o, T((cx, cy, z)) @ R(rot))


def label_quad(name, cx, cy, z, w, h, material, rot=0.0):
    o = obj(name, [(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [(0, 1, 2, 3)], material)
    uv = o.data.uv_layers.new(name="UVMap")
    for i, c in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))):
        uv.data[i].uv = c
    return bake(o, T((cx, cy, z)) @ R(rot))


def resistor(tex, cx, cy, z, l, w, h, rot=0.0, cap=.32):
    o = chip_part("resistor", cx, cy, z, l, w, h, mat("res_body", "#e8e6e0", .5), rot, cap)
    return [o, label_quad("mark", cx, cy, z + h * .985, l - 2 * cap, w * .97, tex_mat(tex, tex), rot)]


def female_header(n, rows=1, h=D.SOCKET_H, material=None):
    """2.54 mm socket strip along x, centred, sitting on z = 0, mouth up."""
    m = material or header_black()
    w = 2.5
    outer = box("h", (n * D.PITCH - .05, w, h), (0, 0, h / 2), m, .12, 2)
    cut = []
    for i in range(n):
        x = (i - (n - 1) / 2) * D.PITCH
        cut.append(box("c", (.95, .95, 3.0), (x, 0, h - 1.0)))
    c = join("cuts", cut)
    o = boolean(outer, [c])
    o.data.materials.clear(); o.data.materials.append(m)
    floors = [label_quad("v", (i - (n - 1) / 2) * D.PITCH, 0, h - 2.2, .93, .93, void()) for i in range(n)]
    leaves = [box("leaf", (.16, .62, 1.4), ((i - (n - 1) / 2) * D.PITCH + s * .36, 0, h - 1.55), gold()) for i in range(n) for s in (-1, 1)]
    tails = [pin((i - (n - 1) / 2) * D.PITCH, 0, -3.0, .2, .55, tin()) for i in range(n)]
    return join("female_header", [o, *floors, *leaves, *tails])


def male_block(n, h=D.SPACER_H, material=None):
    """Plastic of a male strip: octagonal 2.54 mm cells."""
    m = material or header_black()
    p, w, c = D.PITCH, 2.5, .35
    top = [(-n * p / 2, -w / 2 + c)]
    for i in range(n):
        x = -n * p / 2 + i * p
        top += [(x + c, -w / 2), (x + p - c, -w / 2), (x + p, -w / 2 + c)]
    outline = top + [(-x, -y) for x, y in top]
    clean = [outline[0]]
    for q in outline[1:]:
        if (q[0] - clean[-1][0]) ** 2 + (q[1] - clean[-1][1]) ** 2 > 1e-6:
            clean.append(q)
    return plate("male_block", clean, [], 0, h, m, r=.06)


# --- protoboard -----------------------------------------------------------------------
def protoboard(holes=True):
    w, d, t = D.BOARD_W, D.BOARD_D, D.PCB_T
    hs = []
    if holes:
        for r in range(D.ROWS):
            for c in range(14):
                hs.append(circle((9.5 - r) * D.PITCH, (6.5 - c) * D.PITCH, .5, 12))
    hs += [circle(sx * 28.53, sy * 18.65, 1.0, 20) for sx in (-1, 1) for sy in (-1, 1)]
    return plate("protoboard", rrect(w, d, .6), hs, 0, t, tex_mat("proto_top", "protoboard", rough=.3, coat=.35),
                 mat("proto_edge", "#8f8a63", .6), uv=(-w / 2, -d / 2, w, d), bottom=tex_mat("proto_bottom", "protoboard_back", coat=.3))


# --- Nano ---------------------------------------------------------------------------------
def usb_c():
    """Receptacle, mouth towards -x, sitting on z = 0; origin at the shell's centre."""
    w, h, l, t = 8.94, 3.2, 7.35, .28
    sh = mat("usb_shell", "#c3c6c9", .26, 1.0, rough_noise=.07)
    outer, inner = rrect(w, h, 1.35, n=10), rrect(w - 2 * t, h - 2 * t, 1.12, n=10)
    shell = plate("usb", outer, [inner], -l / 2, l / 2, sh, r=.07)
    back = plate("usb_b", rrect(w - .3, h - .3, 1.2, n=8), [], l / 2 - .5, l / 2 - .25, mat("usb_resin", "#1b1b1d", .5))
    tongue = box("tongue", (6.7, .7, 5.0), (0, 0, .9), mat("usb_tongue", "#161618", .45), .1, 1)
    pads = [box("p", (.26, .05, 3.6), (-2.75 + i * .5, s * .37, .3), gold()) for i in range(12) for s in (-1, 1)]
    o = join("usb_c", [shell, back, tongue, *pads])
    bake(o, T((0, 0, h / 2)) @ Matrix(((0, 0, 1, 0), (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 0, 1))))
    # photo 10: two small dimples, and two notches in the rear edge with a tab folded down in each
    ex = [lathe("dimple", [(0, -.05), (.14, -.04), (.24, .012), (.34, .012), (.38, -.01)], sh, 24) for s in (-1, 1)]
    for s, o_ in zip((-1, 1), ex):
        bake(o_, T((l / 2 - 1.25, s * 1.95, h)))
    ex += [box("notch", (.95, 1.5, .03), (l / 2 - .46, s * 2.05, h + .004), mat("usb_notch", "#0e0e0f", .6), 0) for s in (-1, 1)]
    ex += [bake(box("fold", (.95, .55, .06), (0, 0, 0), sh, .02, 1), T((l / 2 - .42, s * 2.05 - .42, h + .02)) @ R(-22 * 1) @ R(18, "X")) for s in (-1, 1)]
    ex += [box("resin", (1.5, 8.3, 2.2), (l / 2 + .55, 0, 1.12), mat("usb_resin", "#1b1b1d", .5), .1, 1)]
    ex += [box("leg", (.28, .3, .12), (l / 2 + 1.35, (i - 5.5) * .59, .06), tin()) for i in range(12)]
    ex += [box("leg", (.95, .3, .10), (l / 2 + .95, (i - 5.5) * .59, .35), tin(), .03, 1) for i in range(12)]
    ex += [box("tab", (1.15, 1.2, .16), (x, s * 5.05, .08), tin(), .06, 1) for x in (.15, 4.1) for s in (-1, 1)]
    ex += [box("leg", (.9, .5, .9), (x, s * 4.5, .45), sh, .1, 1) for x in (.15,) for s in (-1, 1)]
    return join("usb_c", [o, *ex])


def tqfp32():
    a = [box("mcu", (7, 7, 1.0), (0, 0, .62), mat("epoxy", "#242527", .55, bump=(.1, .004)), .10, 2)]
    a.append(label_quad("mark", 0, 0, 1.122, 6.8, 6.8, tex_mat("mcu", "mcu")))
    a.append(cyl("dot", .42, .02, (-2.55, 2.55, 1.125), mat("epoxy_dot", "#17181a", .35), seg=24))
    for s in range(4):
        for i in range(8):
            y = (i - 3.5) * .8
            prof = [(3.45, .62), (3.95, .62), (4.12, .12), (4.62, .12), (4.62, 0), (4.0, 0), (3.83, .5), (3.45, .5)]
            vs = [(x, y + q, z) for q in (-.17, .17) for x, z in prof]
            n = len(prof)
            fs = [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(k, (k + 1) % n, (k + 1) % n + n, k + n) for k in range(n)]
            p = obj("lead", vs, fs, tin(), 30)
            a.append(bake(p, R(90 * s)))
            a.append(bake(box("pad", (1.2, .44, .05), (4.5, y, .02), solder(), 0), R(90 * s)))
    return join("mcu", a)


def nano():
    L, W, t = D.NANO_L, D.NANO_W, D.PCB_T
    A = lambda x, y: (x - L / 2, W / 2 - y)
    x0 = (L - 14 * D.PITCH) / 2
    ph = {("D", i): A(x0 + D.PITCH * i, W / 2 - 7.62) for i in range(15)} | {("A", i): A(x0 + D.PITCH * i, W / 2 + 7.62) for i in range(15)}
    hs = [circle(*p, .5, 14) for p in ph.values()]
    hs += [circle(*A(x, y), .5, 14) for x in (39.33, 41.83) for y in (6.8, 9.34, 11.88)]
    hs += [circle(*A(x, y), .86, 18) for x in (1.28, L - 1.38) for y in (1.36, W - 1.36)]
    o = [plate("nano", rrect(L, W, .35), hs, 0, t, tex_mat("nano_top", "nano", coat=.4), mat("nano_edge", "#7f8a68", .6),
               uv=(-L / 2, -W / 2, L, W), bottom=mat("nano_bottom", "#154f82", .35, coat=.3))]
    o.append(bake(usb_c(), T((*A(2.45, 9.1), t))))
    o.append(bake(tqfp32(), T((*A(15.85, 9.0), t)) @ R(-135)))
    # resonator
    x, y = A(21.1, 5.1)
    r = [box("xt", (3.1, 1.25, .75), (0, 0, .42), mat("xtal", "#8a7f70", .4), .12, 2), box("xl", (2.3, .62, .03), (0, 0, .81), mat("xtal_lid", "#4b4640", .4), 0)]
    r += [box("xc", (.45, 1.28, .5), (s * 1.42, 0, .28), tin(), .08, 1) for s in (-1, 1)]
    o.append(bake(join("xtal", r), T((x, y, t)) @ R(-47)))
    # reset button
    x, y = A(26.72, 8.95)
    r = [box("bb", (3.55, 6.2, 1.5), (0, 0, .78), mat("btn_frame", "#c9ccce", .33, 1.0), .22, 2), box("bi", (2.65, 4.35, .5), (0, 0, 1.62), mat("btn_frame", "#c9ccce", .33, 1.0), .25, 2),
         box("bp", (1.5, 2.75, .9), (0, 0, 2.0), mat("btn_cap", "#cfc7a4", .5), .22, 3)]
    r += [box("bt", (.7, 1.5, .14), (0, s * 3.7, .1), tin(), .05, 1) for s in (-1, 1)]
    o.append(bake(join("button", r), T((x, y, t))))
    led = mat("led_body", "#e9e7dc", .35, sss=.4, sss_scale=.4)
    for yy in (5.85, 8.05, 10.3, 12.5):
        o += [bake(q, T((0, 0, 0))) for q in resistor("res102", *A(30.55, yy), t, 1.65, .85, .45)]
        o.append(chip_part("led", *A(33.45, yy), t, 1.7, .85, .5, led, cap=.3))
        o.append(box("lens", (.55, .6, .1), (*A(33.45, yy), t + .5), mat("led_lens", "#f5f3e6", .15, sss=.5, sss_scale=.3), .04, 1))
    # header strips and solder on the pins that are actually fitted
    for side, names in (("D", D.NANO_D), ("A", D.NANO_A)):
        idx = [names.index(p) for p in D.NANO_FITTED[side]]
        lo, hi = 3, 10 if side == "D" else 14
        lo = 3 if side == "D" else 7
        n = hi - lo + 1
        cx = (ph[(side, lo)][0] + ph[(side, hi)][0]) / 2
        cy = ph[(side, lo)][1]
        o.append(bake(male_block(n), T((cx, cy, -D.SPACER_H))))
        for i in range(lo, hi + 1):
            x, y = ph[(side, i)]
            o.append(pin(x, y, -D.SPACER_H - 5.8, t + (.75 if i in idx else -.3)))
            if i in idx:
                o.append(dome(x, y, t, .86, .85))
    return join("nano", o)


def nano_place():
    d9, vin = D.hole(D.nano_hole("D", "D9")), D.hole(D.nano_hole("A", "D13".replace("D13", "VIN")))
    ys = [D.hole(D.nano_hole("D", p))[1] for p in ("D9",)]
    y0 = ys[0] + 3 * D.PITCH           # index 0
    cy = y0 - 7 * D.PITCH
    cx = (d9[0] + vin[0]) / 2
    return T((cx, cy, D.MODULE_Z)) @ R(-90)


# --- stepper drivers ---------------------------------------------------------------------------
def _driver_common(name, top, edge, bottom, hs):
    L, W, t = D.DRV_L, D.DRV_W, D.PCB_T
    o = [plate(name, rrect(L, W, .25), hs, 0, t, top, edge, uv=(-L / 2, -W / 2, L, W), bottom=bottom)]
    for s in (-1, 1):
        o.append(bake(male_block(8), T((0, s * 6.35, -D.SPACER_H))))
        for i in range(8):
            x = (i - 3.5) * D.PITCH
            o.append(pin(x, s * 6.35, -D.SPACER_H - 5.8, t + .8))
            o.append(dome(x, s * 6.35, t, .88, .9))
    return o


def finned(l, w, h, base, n, tip, root):
    """Extruded sink: n tapered fins running along x."""
    p = [(-w / 2, 0), (w / 2, 0), (w / 2, base)]
    pitch = (w - root) / (n - 1)
    for i in reversed(range(n)):
        y = -w / 2 + root / 2 + i * pitch
        p += [(y + root / 2, base), (y + tip / 2, h), (y - tip / 2, h), (y - root / 2, base)]
    p.append((-w / 2, base))
    q = [p[0]]
    for a in p[1:]:
        if abs(a[0] - q[-1][0]) + abs(a[1] - q[-1][1]) > 1e-5:
            q.append(a)
    if abs(q[0][0] - q[-1][0]) + abs(q[0][1] - q[-1][1]) < 1e-5:
        q.pop()
    o = plate("sink", q, [], -l / 2, l / 2, mat("sink_alu", "#d5d9dc", .46, 1.0, rough_noise=.07, bump=(.35, .006)), r=.05)
    return bake(o, Matrix(((0, 0, 1, 0), (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 0, 1))))


def trimpot():
    r = [box("tp", (3.7, 3.4, 1.1), (0, 0, .55), mat("tp_white", "#e9e6df", .5), .12, 2)]
    r.append(lathe("tpd", [(0, 1.25), (.3, 1.25), (.42, 1.42), (.9, 1.55), (1.28, 1.72), (1.42, 1.62), (1.45, 1.1), (0, 1.1)], mat("tp_metal", "#c4c2bd", .25, 1.0), 40))
    red = mat("tp_red", "#6d1f1c", .4, .3)
    for a in (45, 225):
        r.append(bake(box("tps", (.7, .9, .05), (0, .85, 1.56), red, .02, 1), R(a)))
    r.append(cyl("tph", .22, .06, (0, 0, 1.27), void(), seg=16))
    return join("trimpot", r)


def tssop28():
    r = [box("ic", (9.7, 4.4, .95), (0, 0, .55), mat("epoxy", "#242527", .55, bump=(.1, .004)), .08, 1)]
    for i in range(14):
        for s in (-1, 1):
            r.append(box("l", (.22, 1.0, .12), ((i - 6.5) * .65, s * 2.7, .08), tin(), .03, 1))
    return join("tssop", r)


def drv8825():
    L, W, t = D.DRV_L, D.DRV_W, D.PCB_T
    A = lambda x, y: (x - L / 2, W / 2 - y)
    vias = [circle(*A(*p), .13, 8) for p in ()]
    o = _driver_common("drv8825", tex_mat("drv_top", "drv8825", coat=.4), mat("drv_edge", "#b9b08e", .6), tex_mat("drv_bottom", "drv8825_back", coat=.3), vias)
    x, y = A(7.1, 7.35)
    o.append(bake(tssop28(), T((x, y, t))))
    o.append(box("tape", (9.0, 9.0, .25), (x, y, t + 1.15), mat("tape", "#d8dadb", .6), 0))
    o.append(bake(finned(9.8, 9.8, 5.0, 1.1, 5, .55, .95), T((x, y, t + 1.27))))
    o.append(bake(trimpot(), T((*A(17.35, 4.55), t)) @ R(0)))
    o += resistor("resR100", *A(18.0, 7.44), t, 3.1, 1.6, .6, 0, .5)
    o += resistor("resR100", *A(18.0, 9.43), t, 3.1, 1.6, .6, 180, .5)
    o.append(chip_part("c", *A(18.45, 11.54), t, 3.2, 1.75, 1.5, ceramic(), 0, .5))
    for x, y, r in ((1.15, 4.06, 90), (12.96, 4.37, 90), (13.25, 10.9, 0), (13.25, 12.3, 0)):
        o.append(chip_part("c", *A(x, y), t, 1.7, .85, .8, cap_orange(), r, .36))
    o += resistor("res152", *A(1.12, 7.74), t, 1.65, .85, .45, 90)
    o += resistor("res103", *A(1.15, 11.4), t, 1.65, .85, .45, 90)
    return join("drv8825", o)


def tmc2209():
    L, W, t = D.DRV_L, D.DRV_W, D.PCB_T
    A = lambda x, y: (x - L / 2, W / 2 - y)
    o = _driver_common("tmc2209", tex_mat("tmc_top", "tmc2209", coat=.4), mat("tmc_edge", "#8c8a72", .6), mat("tmc_bottom", "#141518", .4, coat=.3), [])
    r = [box("ic", (5, 5, .85), (0, 0, .43), mat("epoxy", "#242527", .55, bump=(.1, .004)), .05, 1)]
    r += [bake(box("l", (.3, .22, .2), (2.5, (i - 3) * .5, .1), tin()), R(90 * s)) for i in range(7) for s in range(4)]
    o.append(bake(join("qfn", r), T((*A(8.1, 7.6), t))))
    # bom.md: the V2.0 board comes with a heat sink. Same size as the DRV8825's, short of the pin labels.
    o.append(box("tape", (8.0, 7.6, .25), (*A(8.1, 7.6), t + .98), mat("tape", "#d8dadb", .6), 0))
    o.append(bake(finned(8.6, 8.0, 5.0, 1.1, 5, .5, .85), T((*A(8.1, 7.6), t + 1.10))))
    o.append(bake(trimpot(), T((*A(17.0, 5.6), t))))
    for y in (8.6, 10.5):
        o.append(chip_part("r", *A(16.6, y), t, 3.1, 1.5, .6, mat("res_body_blk", "#17181a", .4), 0, .5))
    for x, y, r in ((12.4, 5.2, 90), (12.4, 7.6, 90), (12.4, 10.0, 90), (4.0, 7.6, 90)):
        o.append(chip_part("c", *A(x, y), t, 1.7, .85, .8, cap_orange(), r, .36))
    return join("tmc2209", o)


def driver_place():
    a, b = D.hole("E4"), D.hole("L9")
    return T(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, D.MODULE_Z)) @ R(90)


def coil_header():
    n = 4
    o = [male_block(n)]
    for i in range(n):
        o.append(pin((i - 1.5) * D.PITCH, 0, -3.0, D.SPACER_H + 6.0, material=tin()))     # silver in photo 09
    return join("coil_header", o)


# --- capacitors ------------------------------------------------------------------------------------
def electrolytic():
    r, h = D.CAP_ELEC["d"] / 2, D.CAP_ELEC["h"]
    can = lathe("can", [(0, 0), (r - .5, 0), (r - .1, .25), (r, .6), (r, 1.4), (r - .28, 1.75), (r, 2.1), (r, h - .35), (r - .35, h), (r - .55, h)], tex_mat("cap_sleeve", "capsleeve", coat=.5), 48)
    uv = can.data.uv_layers.new(name="UVMap")
    for p in can.data.polygons:
        us = []
        for li in p.loop_indices:
            c = can.data.vertices[can.data.loops[li].vertex_index].co
            us.append(((math.atan2(c.y, c.x) / (2 * pi)) % 1, c.z / h))
        wrap = max(u for u, _ in us) - min(u for u, _ in us) > .5
        for li, (u, v) in zip(p.loop_indices, us):
            uv.data[li].uv = (u + 1 if wrap and u < .5 else u, v)
    top = lathe("top", [(0, h - .12), (r - .6, h - .12), (r - .52, h)], alu(), 40)
    leads = [pin(0, s * D.PITCH, -3.4, 0, .45, tin()) for s in (-1, 1)]
    legs = [tube("lead", smooth_path([(0, s * 1.0, .3), (0, s * 1.4, -.3), (0, s * D.PITCH, -.9), (0, s * D.PITCH, -3.0)], .3), .25, tin(), 8) for s in (-1, 1)]
    for l in leads:
        bpy.data.objects.remove(l, do_unlink=True)
    return join("cap_electrolytic", [can, top, *legs])


CAP_LEAN = 12


def ceramic_cap():
    """Dipped teardrop, standing on two legs 5.08 mm apart along y."""
    y = mat("cap_yellow", "#dd9a1c", .28, coat=.6)
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=20, radius=1)
    for v in bm.verts:
        z = v.co.z
        k = 1 - .34 * max(0, -z) ** 1.5
        v.co = Vector((v.co.x * 1.12 * k, v.co.y * 2.55 * k, z * 2.75))
    me = bpy.data.meshes.new("drop")
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new("drop", me)
    bpy.context.collection.objects.link(o)
    me.materials.append(y)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    bake(o, T((0, 0, 4.1)))
    legs = [tube("leg", smooth_path([(0, s * .9, 1.9), (0, s * 1.7, 1.2), (0, s * D.PITCH, .5), (0, s * D.PITCH, -2.6)], .3), .25, tin(), 8) for s in (-1, 1)]
    lean = T((0, 0, .5)) @ Matrix.Rotation(math.radians(CAP_LEAN), 4, "Y") @ T((0, 0, -.5))          # away from the big one, or they would share the same place
    bake(o, lean)
    for v in [v for q in legs for v in q.data.vertices]:
        v.co = v.co.lerp(lean @ v.co, min(1, max(0, (v.co.z - .5) / .7)))
    return join("cap_ceramic", [o, *legs])


# --- motor -------------------------------------------------------------------------------------------
def motor():
    """Usongshine 17HS4023, from the photos of it out of the rig.

    Origin on the rear face, shaft up +z, plug towards +y (turned with the bracket).
    """
    w, H = D.MOTOR_W, D.MOTOR_BODY
    L, K = D.MOTOR_LAM, D.MOTOR_REAR
    def octagon(w, c): return [(-w / 2 + c, -w / 2), (w / 2 - c, -w / 2), (w / 2, -w / 2 + c), (w / 2, w / 2 - c), (w / 2 - c, w / 2), (-w / 2 + c, w / 2), (-w / 2, w / 2 - c), (-w / 2, -w / 2 + c)]
    def quarter(pts, q): return [(x * math.cos(q * pi / 2) - y * math.sin(q * pi / 2), x * math.sin(q * pi / 2) + y * math.cos(q * pi / 2)) for x, y in pts]
    ch, e = D.MOTOR_CHAMFER, L["half"]
    h4 = [(sx * D.MOTOR_HOLES / 2, sy * D.MOTOR_HOLES / 2) for sx in (-1, 1) for sy in (-1, 1)]
    paint = mat("motor_paint", "#131315", .40, coat=.12, coat_rough=.3, bump=(.45, .012))          # satin black, faint orange peel
    face = mat("motor_face", "#e6e2da", .24, 1.0, aniso=.75, radial=True, rough_noise=.04)          # faced on a lathe: highlights fan out from the shaft
    bare = mat("lamination", "#b9b7b1", .34, 1.0, rough_noise=.05)
    dark = mat("lam_dark", "#1c1c1d", .6, .3)

    # rear bell: textured black, engraved, screws sunk in round wells
    o = [plate("rear", octagon(w, ch), [circle(*q, K["well_d"] / 2, 40) for q in h4] + [circle(0, 0, K["bore_d"] / 2, 56)], 0, L["z0"], paint, r=.45, seg=3)]
    o.append(bake(label_quad("engraving", 0, 0, 0, 23.4, 15.0, tex_mat("motor_engraving", "motor", rough=.4)), T((0, 11.9, -.012)) @ Matrix.Rotation(pi, 4, "Y")))
    for x, y in h4:
        o.append(lathe("well", [(K["well_d"] / 2, .3), (K["well_d"] / 2, 2.6), (0, 2.6)], paint, 40, loc=(x, y, 0)))
        r = K["screw_d"] / 2                      # raised cheese head with a six-lobe and cross recess
        head = lathe("screw", [(0, .75), (1.35, .72), (1.95, .86), (r - .06, 1.15), (r, 1.45), (r, 2.6)], steel(), 48, loc=(x, y, 0))
        o.append(head)
        star = []
        for i in range(48):
            a = 2 * pi * i / 48
            star.append(((1.12 + .30 * math.cos(6 * a)) * math.cos(a), (1.12 + .30 * math.cos(6 * a)) * math.sin(a)))
        o.append(bake(plate("recess", star, [], .55, .80, mat("screw_recess", "#8f8c84", .42, 1.0)), T((x, y, 0)) @ R(17 * (x + 2 * y))))
        o.append(cyl("pit", .42, .3, (x, y, .66), void(), seg=16))
    zinc = mat("bearing_grey", "#8d8781", .36, 1.0, aniso=.4, radial=True)
    b, q_ = K["bore_d"] / 2, K["race_d"] / 2
    o.append(lathe("bore", [(b, .25), (b, .9), (b - .12, 1.0), (b - .12, 1.5), (b - .3, 1.6), (b - .3, 2.4)], mat("bore_steel", "#c3c2bd", .25, 1.0), 56))
    o.append(lathe("race", [(q_ + .3, 2.4), (q_, 1.0), (q_ - .12, .88), (2.8, .88), (2.72, 1.0), (2.72, 2.2)], zinc, 56))
    o.append(lathe("gap", [(2.75, 1.9), (0, 1.9)], void(), 40))
    s = K["shaft_d"] / 2
    o.append(lathe("rearend", [(0, .62), (.5, .60), (s - .25, .62), (s, .85), (s, 1.9)], zinc, 48))

    # stator: thin sheets, flush and painted on the flats, set back and bare where the corners are cut
    z, n = L["z0"], 14
    step = (L["z1"] - L["z0"]) / n
    c2 = L["chamfer"]
    for i in range(n):
        z0, z1 = L["z0"] + i * step + .035, L["z0"] + (i + 1) * step - .035
        q = plate("lam", octagon(w - .10, c2), [], z0, z1, paint, r=.04)
        q.data.materials.append(bare)
        for f_ in q.data.polygons:
            v = f_.center
            if min(abs(v.x), abs(v.y)) > e - .4 and L["corner_z0"] - .1 < v.z < L["corner_z1"] + .1:
                f_.material_index = 3
        o.append(q)
    o.append(plate("lamcore", octagon(w - .55, c2 + .1), [], L["z0"] - .1, L["z1"] + .1, dark))
    t_ = .004                                     # a hair proud of the bell, so no seam shows
    corner = [(e, -w / 2 - t_), (w / 2 - ch, -w / 2 - t_), (w / 2 + t_, -w / 2 + ch), (w / 2 + t_, -e), (w / 2 - 1.4, -e), (e, -w / 2 + 1.4)]
    for q in range(4):                            # the bells reach further along the stack at the corners
        o.append(plate("post", quarter(corner, q), [], 1.0, L["corner_z0"], paint, r=.10, seg=2))
        o.append(plate("post", quarter(corner, q), [], L["corner_z1"], H - 1.0, paint, r=.10, seg=2))

    # front bell: black sides, a bare machined face with a hairline of paint at its edge
    o.append(plate("front", octagon(w, ch), [circle(*q, 1.62, 32) for q in h4], L["z1"], H, face, paint, r=.18, seg=2))
    for q in h4:                                  # M3 thread, its first turn chamfered
        prof, zz = [(1.72, H + .002), (1.48, H - .22)], H - .22
        while zz > H - 4.6:
            prof += [(1.24, zz - .2), (1.27, zz - .25), (1.50, zz - .45), (1.50, zz - .5)]
            zz -= .5
        th = lathe("thread", prof, mat("thread", "#8a857b", .34, 1.0), 28, 20)
        th.data.flip_normals()
        o.append(bake(th, T((*q, 0))))
        o.append(cyl("bottom", 1.45, .05, (*q, H - 4.8), void(), seg=20))
    # pilot: turned ring that flares in two steps to the face, black disc flush on top right to its edge
    pr, t = D.PILOT_D / 2, H + D.PILOT_H
    ring = mat("pilot", "#d9d8d5", .20, 1.0, aniso=.5, radial=True)
    o.append(lathe("pilot", [(pr - .42, t - .06), (pr - .30, t - .10), (pr - .22, H + 1.15), (pr - .10, H + 1.08), (pr - .08, H + .82), (pr - .20, H + .74), (pr - .18, H + .52), (pr, H + .42), (pr, H + .12), (pr + .06, H - .02)], ring, 96))
    o.append(lathe("disc", [(4.35, t - .35), (4.35, t - .02), (4.42, t), (pr - .46, t), (pr - .38, t - .08), (pr - .40, t - .3)], mat("motor_label", "#1b1b1c", .52, bump=(.22, .012)), 96))
    o.append(lathe("lip", [(4.35, t - .1), (4.30, H + 1.1), (4.24, H + 1.0), (4.20, H + .6)], ring, 56))
    o.append(lathe("raceo", [(4.24, H + .62), (3.72, H + .62), (3.66, H + .52), (3.66, H - .3)], ring, 56))
    o.append(lathe("seal", [(3.70, H + .30), (3.30, H + .30)], void(), 48))
    o.append(lathe("racei", [(3.36, H - .3), (3.36, H + .55), (3.28, H + .62), (2.72, H + .62), (2.66, H + .5), (2.50, H + .5)], ring, 56))
    fixed = o

    # shaft: round where it leaves the bearing, milled flat above with the cutter's round run-out
    r, f, top = D.SHAFT_D / 2, D.SHAFT_FLAT - D.SHAFT_D / 2, H + D.SHAFT_L
    sh = mat("shaft", "#cbc7bf", .19, 1.0, aniso=.55, rough_noise=.05)
    s = lathe("shaft", [(0, H - .4), (r, H - .4), (r, top - .55), (r - .55, top), (0, top)], sh, 72)
    z1 = H + D.SHAFT_FLAT_Z
    side = [(f, top + 2), (f, z1 + 1.1)] + [(f + 3.2 * (1 - math.cos(a)), z1 + 1.1 - 3.2 * math.sin(a)) for a in (.12 * i for i in range(1, 9))] + [(f + 6, z1 - 1.5), (f + 6, top + 2)]
    cutter = plate("mill", side, [], -4, 4, sh)
    cutter.data.transform(Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1))))
    from lib import fix_normals
    shaft = boolean(s, [fix_normals(cutter)])
    shaft.name = "motor_shaft"

    # socket on the side: black ledge of the rear bell, its green board, the white PH-style shroud
    wh = mat("nylon", "#eceae3", .40, sss=.5, sss_scale=1.0)
    y0 = w / 2
    c = [box("ledge", (16.2, 3.4, 2.0), (0, y0 + .5, 1.35), paint, .45, 3)]
    c += [box("pcb", (16.0, 4.2, .85), (0, y0 + 1.0, 2.75), mat("socket_pcb", "#7f8f3a", .5, coat=.2), .05, 1)]
    c += [box("floor", (15.9, 3.7, .9), (0, y0 + 1.55, 3.6), wh, .15, 2)]
    c += [box("cheek", (3.5, 3.7, 5.0), (sx_ * 6.2, y0 + 1.55, 5.65), wh, .22, 2) for sx_ in (-1, 1)]
    c += [box("lip", (3.5, 1.0, .7), (sx_ * 6.2, y0 + 3.6, 7.8), wh, .2, 2) for sx_ in (-1, 1)]
    c += [box("back", (15.0, 1.0, 4.9), (0, y0 + .3, 5.6), wh, .2, 1)]
    dk = mat("nylon_gap", "#8a887f", .7)
    c += [box("slot", (.8, 1.75, .05), (sx_ * 6.5, y0 + 1.9, 8.155), dk) for sx_ in (-1, 1)]
    c += [box("slotrim", (1.5, .12, .05), (sx_ * 6.3, y0 + .62, 8.155), dk) for sx_ in (-1, 1)]
    return join("motor", [*fixed, *c]), shaft


COIL_X = [(3.5 - w) * D.MOTOR_PLUG["pitch"] for w in D.MOTOR_PLUG["used"]]     # along the plug, in the motor frame


def motor_plug():
    """The cable's own housing, pushed into the socket: an H of ribs on top, two wings behind. Same frame as the motor."""
    wh = mat("nylon", "#eceae3", .40, sss=.5, sss_scale=1.0)
    y0, z = D.MOTOR_W / 2, D.MOTOR_PLUG["wire_z"]
    r = [box("body", (8.7, 6.6, 3.4), (0, y0 + 3.9, z + .9), wh, .2, 2), box("sill", (8.7, .8, 1.1), (0, y0 + 1.0, z + 2.6), wh, .15, 2)]
    r += [box("rail", (.75, 6.0, .95), (sx * 3.95, y0 + 4.1, z + 2.85), wh, .16, 2) for sx in (-1, 1)]
    r += [box("back", (13.0, 2.4, 2.9), (0, y0 + 6.3, z), wh, .22, 2)]
    r += [plate("wing", [(sx * 5.0, y0 + 5.0), (sx * 6.5, y0 + 5.0), (sx * 7.6, y0 + 7.6), (sx * 5.0, y0 + 7.6)][::sx], [], z - 1.1, z + 1.3, wh, r=.15) for sx in (-1, 1)]
    r += [cyl("wh", .82, .1, (x, y0 + 7.48, z), mat("nylon_gap", "#8a887f", .7), "y", 20) for x in COIL_X]
    o = join("motor_plug", r)
    return o


def motor_heatsink():
    """Black anodised, cross-cut into 11 x 13 flat pins (photo). Pins point down from the motor's rear."""
    l, w, h = D.HEATSINK
    blk = mat("anodised", "#17181a", .36, .75, bump=(.5, .004))
    o = [box("base", (l, w, 1.8), (0, 0, -.9 - .3), blk, .15, 1)]
    nx, ny = 11, 13
    for i in range(nx):
        for j in range(ny):
            x, y = (i - (nx - 1) / 2) * (l - 2.1) / (nx - 1), (j - (ny - 1) / 2) * (w - .9) / (ny - 1)
            o.append(box("pin", (2.0, .85, h - 1.9), (x, y, -2.0 - (h - 1.9) / 2), blk, .08, 1))
    pad = box("pad", (l - 1, w - 1, .3), (0, 0, -.15), mat("thermal_pad", "#c9ced2", .7))
    return join("motor_heatsink", [*o, pad])


# --- panel parts ---------------------------------------------------------------------------------------
def jack():
    """Threaded DC socket. Origin on the panel's counterbore face, +z out of the box."""
    J = D.JACK
    rb = mat("jack_plastic", "#131315", .33, coat=.2)
    rt = J["thread_d"] / 2
    ft, fr = J["flange_t"], J["flange_d"] / 2
    prof = [(3.1, ft - .1), (fr - .5, ft), (fr - .12, ft - .12), (fr, ft - .5), (fr, 0), (rt, 0)]
    z = 0
    while z > -5.0:
        prof += [(rt - .32, z - .28), (rt, z - .56)]
        z -= .56
    prof += [(rt - .4, z - .1), (rt - .4, -7.6), (0, -7.6)]
    o = [lathe("jack", prof, rb, 64, 25)]
    for v in o[0].data.vertices:                  # two flats on the thread stop it turning in the panel
        if v.co.z < -.01:
            v.co.y = max(-J["flat"] / 2, min(J["flat"] / 2, v.co.y))
    ring = mat("jack_ring", "#d8b98c", .2, 1.0)
    o.append(lathe("ring", [(3.12, ft - 4), (3.12, ft + .02), (3.35, ft + .12), (3.95, ft + .12), (4.05, ft - .05)], ring, 56))
    o.append(lathe("bore", [(3.12, ft - .1), (3.1, -5.2), (0, -5.2)], void(), 48))
    o.append(lathe("pin", [(0, ft - .7), (.55, ft - .7), (1.0, ft - 1.2), (1.0, -5.1)], mat("jack_pin", "#c9c7c0", .25, 1.0), 32))
    o.append(box("tabp", (1.9, .4, 3.4), (-2.6, 0, -9.0), tin(), .08, 1))
    o.append(box("tabn", (1.9, .4, 3.4), (2.6, 0, -9.0), tin(), .08, 1))
    return join("jack", o)


def jack_nut():
    af, h = D.JACK["nut_af"], D.JACK["nut_t"]
    rc = af / math.sqrt(3)
    hexa = [(rc * math.cos(pi / 3 * i), rc * math.sin(pi / 3 * i)) for i in range(6)]
    m = mat("nut", "#b9bbbd", .25, 1.0, rough_noise=.08)
    o = plate("nut", hexa, [circle(0, 0, D.JACK["thread_d"] / 2 - .05, 40)], -h / 2, h / 2, m, r=.0)
    cone = lathe("cone", [(0, -h / 2 - .01), (af / 2 * .96, -h / 2 - .01), (af / 2 * 1.2, -h / 2 + .75), (af / 2 * 1.2, h / 2 - .75), (af / 2 * .96, h / 2 + .01), (0, h / 2 + .01)], m, 64)
    mo = o.modifiers.new("i", "BOOLEAN")
    mo.object, mo.operation, mo.solver = cone, "INTERSECT", "EXACT"
    from lib import apply_mods
    o = apply_mods(o)
    bpy.data.objects.remove(cone, do_unlink=True)
    o.name = "jack_nut"
    return o


def switch():
    """Round KCD1 rocker. Origin on the panel's outer face, +z out; O at the top (+y)."""
    S = D.SWITCH
    bz, rb, rr = S["bezel_t"], S["bezel_d"] / 2, S["rocker_d"] / 2
    gl = mat("switch_gloss", "#161617", .52, bump=(.22, .005))
    sat = mat("switch_satin", "#17171a", .42, bump=(.2, .004))
    o = [lathe("bezel", [(rr + .2, .4), (rr + .2, bz - .35), (rr + .45, bz - .12), (rr + .8, bz), (rr + 1.3, bz - .02), (rb - .55, bz - .95), (rb - .18, bz - 1.15), (rb, bz - 1.5), (rb, 0), (S["body_d"] / 2, 0)], gl, 96, 50)]
    o.append(lathe("body", [(S["body_d"] / 2, .05), (S["body_d"] / 2, -S["body_l"] + .8), (S["body_d"] / 2 - .8, -S["body_l"]), (0, -S["body_l"])], sat, 72))
    o.append(lathe("collar", [(S["body_d"] / 2 - .1, -8.2), (S["body_d"] / 2 + .25, -8.5), (S["body_d"] / 2 + .25, -11.6), (S["body_d"] / 2 - .1, -11.9)], sat, 72))
    o += [bake(box("key", (3.4, 1.2, 5.4), (0, S["body_d"] / 2 - .2, -5.0), sat, .3, 1), R(q)) for q in (28, 152, 208, 332)]
    o.append(lathe("well", [(rr + .25, bz - .6), (rr + .25, -1.5), (0, -1.5)], void(), 64))
    # rocker: two shallow planes meeting at the centre, clipped to the round well
    n, vs, fs = 72, [], []
    def zt(y): return bz + .75 - .05 * y - .006 * (rr * rr - y * y) ** .5 * 3      # one gently dished face, pressed at I
    ring_n = 10
    vs.append((0, 0, zt(0)))
    for k in range(1, ring_n + 1):
        q = rr * k / ring_n
        for i in range(n):
            a = 2 * pi * i / n
            x, y = q * math.cos(a), q * math.sin(a)
            vs.append((x, y, zt(y) - (.25 if k == ring_n else 0)))
    fs += [(0, 1 + i, 1 + (i + 1) % n) for i in range(n)]
    for k in range(1, ring_n):
        a, b = 1 + (k - 1) * n, 1 + k * n
        fs += [(a + i, b + i, b + (i + 1) % n, a + (i + 1) % n) for i in range(n)]
    base = len(vs)
    vs += [(rr * math.cos(2 * pi * i / n), rr * math.sin(2 * pi * i / n), -1.2) for i in range(n)]
    last = 1 + (ring_n - 1) * n
    fs += [(last + i, base + i, base + (i + 1) % n, last + (i + 1) % n) for i in range(n)]
    o.append(obj("rocker", vs, fs, gl, 25))
    ink = mat("switch_ink", "#b9bbbb", .6)
    zc = 4.55
    tO = lathe("O", [(1.38, .03), (1.70, .03)], ink, 48)
    o.append(bake(tO, T((0, zc, zt(zc))) @ Matrix.Rotation(math.atan((zt(5) - zt(4))), 4, "X")))
    o.append(bake(box("I", (.40, 3.0, .02), (0, 0, .03), ink), T((0, -zc, zt(-zc))) @ Matrix.Rotation(math.atan(zt(-4) - zt(-5)), 4, "X")))
    # snap ears on the sides
    o += [box("ear", (.9, 3.2, 6.0), (s * (S["body_d"] / 2 + .15), 0, -5.2), sat, .3, 1) for s in (-1, 1)]
    # the two blades at the back lie flat, one above the other; each comes out of the body between two bent ears (photo)
    w, t, l = S["blade"][0] / 2, S["blade"][1], S["blade"][2]
    half = [(3.45, .4), (3.45, -1.25), (3.05, -1.6), (2.75, -1.35), (2.75, -.7), (w, -.7), (w, -l + .75), (w - .55, -l)]
    for y in S["blade_z"]:
        b = plate("blade", [*half, *((-x, z) for x, z in reversed(half))], [circle(0, -5.0, .7, 20)], -t / 2, t / 2, tin())
        o.append(bake(b, T((-S["blade_x"], y, -S["body_l"])) @ Matrix.Rotation(pi / 2, 4, "X")))
    return join("switch", o)


# --- encoder ----------------------------------------------------------------------------------------------
def as5600():
    """Origin at the PCB's centre plane, +z = chip side."""
    A5 = D.AS5600
    w, h, t = A5["w"], A5["h"], A5["t"]
    A = lambda x, y: (x - w / 2, h / 2 - y)
    pw = [A(4.65, h / 2 - 2.54 + 2.54 * i) for i in range(3)]
    ic = [A(18.35, h / 2 - 3.81 + 2.54 * i) for i in range(4)]
    hs = [circle(*A(x, y), 1.75, 28) for x in (3.55, w - 3.55) for y in (3.55, h - 3.55)] + [circle(*p, .5, 14) for p in pw + ic]
    o = [plate("as5600", rrect(w, h, 1.0), hs, -t / 2, t / 2, tex_mat("enc_top", "as5600", coat=.4), mat("enc_edge", "#8d6f4c", .7, bump=(.3, .02)),
               uv=(-w / 2, -h / 2, w, h), bottom=tex_mat("enc_bottom", "as5600_back", coat=.3))]
    r = [box("ic", (4.9, 3.9, 1.35), (0, 0, .95), mat("epoxy", "#242527", .55, bump=(.1, .004)), .1, 2), label_quad("m", 0, 0, 1.628, 4.8, 3.8, tex_mat("sensorchip", "sensorchip"))]
    for i in range(4):
        for s in (-1, 1):
            x = (i - 1.5) * 1.27
            r.append(box("l", (.42, .12, .75), (x, s * 2.15, .55), tin(), .03, 1)); r.append(box("l", (.42, 1.0, .12), (x, s * 2.65, .16), tin(), .03, 1))
    o.append(bake(join("soic", r), T((*A(11.5, 11.5), t / 2)) @ R(-90)))
    for x, y1, y2 in ((8.1, 4.7, 18.3), (11.5, 4.7, 18.3), (14.9, 4.7, 18.3)):
        o.append(chip_part("c", *A(x, y1), t / 2, 1.7, .85, .7, cap_orange(), 90, .36))
        o.append(chip_part("r", *A(x, y2), t / 2, 1.7, .85, .45, mat("res_body_blk", "#17181a", .4), 90, .33))
    ye = mat("header_yellow", "#e2b51d", .42)
    for pts in (pw, ic):
        n = len(pts)
        cx, cy = pts[0][0], sum(p[1] for p in pts) / n
        blk = male_block(n, material=ye)
        o.append(bake(blk, T((cx, cy, -t / 2 - D.SPACER_H)) @ R(90)))
        for x, y in pts:
            o.append(pin(x, y, -t / 2 - D.SPACER_H - 6.0, t / 2 + .9))
            o.append(dome(x, y, t / 2, .85, .8))
    return join("as5600", o)


ENC_SOCKET_H = D.SOCKET_H     # photo: black strips cut from a female header, 3.3x the yellow plastic's height


def encoder_socket(n):
    o = female_header(n, h=ENC_SOCKET_H)
    return o


# --- bearing, magnet, coin, feet ----------------------------------------------------------------------------
def bearing():
    """608 on its side: axis +x, from x = 0 to 7."""
    B = D.BEARING
    ro, ri, w = B["od"] / 2, B["id"] / 2, B["w"]
    st = steel()
    o = [lathe("outer", [(9.35, .1), (9.55, 0), (ro - .3, 0), (ro, .3), (ro, w - .3), (ro - .3, w), (9.55, w), (9.35, w - .1), (9.35, .1)], st, 96)]
    o.append(lathe("inner", [(ri, .3), (ri + .3, 0), (5.85, 0), (6.05, .1), (6.05, w - .1), (5.85, w), (ri + .3, w), (ri, w - .3), (ri, .3)], st, 72))
    sh = mat("shield", "#a9acae", .3, 1.0, aniso=.3, rough_noise=.05)
    for z, s in ((.35, -1), (w - .35, 1)):
        o.append(lathe("shield", [(6.2, z), (6.35, z + s * .06), (8.6, z + s * .06), (8.9, z + s * .16), (9.32, z + s * .16)], sh, 80))
        o.append(lathe("gap", [(6.0, z - s * .2), (6.4, z - s * .2)], void(), 48))
    b = join("bearing", o)
    return bake(b, Matrix.Rotation(pi / 2, 4, "Y"))


def magnet():
    d, h = D.MAGNET["d"], D.MAGNET["h"]
    return cyl("magnet", d / 2, h, (0, 0, 0), mat("magnet", "#c6c8ca", .16, 1.0), ch=.18)


def coin():
    d, h = D.COIN["d"], D.COIN["h"]
    r = d / 2
    o = lathe("coin", [(0, -h / 2), (r - .25, -h / 2), (r, -h / 2 + .25), (r, h / 2 - .25), (r - .25, h / 2), (0, h / 2)], mat("copper", "#b06a40", .3, 1.0), 96)
    face = lambda: plate("face", circle(0, 0, r - .25, 72), [], h / 2, h / 2 + .01, tex_mat("coin_face", "coin", bump=.35), uv=(-r, -r, d, d))
    back = bake(face(), Matrix.Rotation(pi, 4, "X"))
    return join("coin", [o, face(), back])


def foot():
    return lathe("foot", [(0, 0), (3.9, 0), (4.0, .1), (4.0, 1.0), (3.4, 1.9), (2.2, 2.4), (0, 2.55)], mat("rubber", "#1b1b1d", .75, bump=(.3, .01)), 40)


# --- the assembly ------------------------------------------------------------------------------------------------
def arm_frame(theta=0.0):
    return T((0, 0, D.ARM_Z)) @ Matrix.Rotation(D.ARM_ZERO + theta, 4, "Z")


def build(driver="drv8825", arm=0.0, swing=0.0, shaft_angle=None):
    P = {}

    def put(pid, o, m=Matrix.Identity(4)):
        o.name = pid
        o.matrix_world = m
        P[pid] = o
        return o

    put("base", stl("base", "base.stl", blue()))
    put("lid", stl("lid", "lid.stl", blue()), T((0, 0, D.LID_Z)))
    put("bracket", stl("bracket", "motor plate.stl", neon()), T((0, 0, D.PLATE_Z)) @ Matrix.Rotation(D.PLATE_ROT, 4, "Z"))
    A = arm_frame(arm)
    put("arm", stl("arm", "arm.stl", blue_arm()), A)
    # pendulum mesh: pivot axis +y towards the arm, rod along +z; hangs at swing = 0
    PM = A @ T((D.PEND_X, 0, D.AXIS_Z)) @ Matrix.Rotation(swing, 4, "X") @ pend_axes()
    put("pendulum", stl("pendulum", "pendulum.stl", neon_flat()), PM)

    put("protoboard", protoboard(), T((*D.BOARD_C, D.BOARD_Z)))
    nx = nano_place()
    put("nano", nano(), nx)
    for side, pid in (("D", "nano-socket-d"), ("A", "nano-socket-a")):
        pins = D.NANO_FITTED[side]
        hs = [D.hole(D.nano_hole(side, p)) for p in (("D9", "D2") if side == "D" else ("A4", "VIN"))]
        put(pid, female_header(8), T(((hs[0][0] + hs[1][0]) / 2, (hs[0][1] + hs[1][1]) / 2, D.BOARD_TOP)) @ R(90))
    put("driver", drv8825() if driver == "drv8825" else tmc2209(), driver_place())
    for row, pid in ((D.DRV_MOTOR_ROW, "driver-socket-motor"), (D.DRV_LOGIC_ROW, "driver-socket-logic")):
        a, b = D.hole(f"E{row}"), D.hole(f"L{row}")
        put(pid, female_header(8), T((a[0], (a[1] + b[1]) / 2, D.BOARD_TOP)) @ R(90))
    a, b = D.hole("G3"), D.hole("J3")
    put("header-coil", coil_header(), T((a[0], (a[1] + b[1]) / 2, D.BOARD_TOP)) @ R(90))
    a, b = D.hole("A5"), D.hole("C5")
    put("cap-electrolytic", electrolytic(), T((a[0], (a[1] + b[1]) / 2, D.BOARD_TOP + 1.6)))
    a, b = D.hole("A4"), D.hole("C4")
    put("cap-ceramic", ceramic_cap(), T((a[0], (a[1] + b[1]) / 2, D.BOARD_TOP)))

    M = T((0, 0, D.MOTOR_Z)) @ Matrix.Rotation(D.PLATE_ROT, 4, "Z")
    mo, sh = motor()
    put("motor", mo, M)
    ang = D.ARM_ZERO + arm if shaft_angle is None else shaft_angle          # the arm turns the shaft with it
    put("motor-shaft", sh, T((0, 0, D.MOTOR_Z)) @ Matrix.Rotation(ang, 4, "Z"))
    put("motor-plug", motor_plug(), M)
    put("motor-heatsink", motor_heatsink(), T((0, 0, D.MOTOR_Z)) @ Matrix.Rotation(D.PLATE_ROT + D.HEATSINK_ROT, 4, "Z"))

    out = Matrix.Rotation(-pi / 2, 4, "X")       # +z of the part to +y of the box
    x, z = D.BACK_PANEL["jack"]
    put("jack", jack(), T((x, D.JACK["seat_y"], z)) @ out @ R(180))
    put("jack-nut", jack_nut(), T((x, D.JACK["boss_y"] - D.JACK["nut_t"] / 2, z)) @ out)
    x, z = D.BACK_PANEL["switch"]
    put("switch", switch(), T((x, D.WALL_OUT, z)) @ out @ R(180))

    # encoder: chip faces the tip, upside down, so VCC is lowest on the arm's +y side
    EM = A @ T((D.AS5600_X, 0, D.AXIS_Z)) @ Matrix(((0, 0, 1, 0), (-1, 0, 0, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
    put("as5600", as5600(), EM)
    A5 = D.AS5600
    back = -A5["t"] / 2 - D.SPACER_H
    flip = Matrix.Rotation(pi, 4, "X")
    put("encoder-socket-power", encoder_socket(3), EM @ T((4.65 - A5["w"] / 2, 0, back - ENC_SOCKET_H)) @ R(90))
    put("encoder-socket-i2c", encoder_socket(4), EM @ T((18.35 - A5["w"] / 2, 0, back - ENC_SOCKET_H)) @ R(90))
    put("bearing", bearing(), A @ T((D.BEARING["x0"], 0, D.AXIS_Z)))
    m = D.MAGNET
    put("magnet", magnet(), PM @ T((0, m["seat_y"] + m["h"] / 2, 0)) @ Matrix.Rotation(-pi / 2, 4, "X"))
    put("coin", coin(), PM @ T((0, 0, D.COIN["z"])) @ Matrix.Rotation(pi / 2, 4, "X"))
    for i, (x, y) in enumerate(D.FEET):
        put(f"foot-{i + 1}", foot(), T((x, y, 1.0)) @ Matrix.Rotation(pi, 4, "X"))
    return P


def pend_axes():
    """Pendulum mesh axes in the arm frame: mesh +y (boss) -> -x (into the arm), mesh +z (rod) -> down."""
    return Matrix(((0, -1, 0, 0), (-1, 0, 0, 0), (0, 0, -1, 0), (0, 0, 0, 1)))
