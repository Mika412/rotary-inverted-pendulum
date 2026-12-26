"""Small modelling toolkit over bpy: primitives with real bevels, and materials.

Units are millimetres (1 Blender unit = 1 mm); export.py scales to metres.
"""
from __future__ import annotations

import math
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
MESHES = REPO / "model" / "meshes"
TEX = HERE / "_tex"
TEX.mkdir(exist_ok=True)

V = Vector


def reset() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.unit_settings.system = "METRIC"
    s.unit_settings.scale_length = 0.001
    _MATS.clear()


def srgb(h: str) -> tuple[float, float, float, float]:
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c) + (1.0,)


# --- materials ---------------------------------------------------------------
_MATS: dict[str, bpy.types.Material] = {}
SPECS: dict[str, dict] = {}                     # what each material is, in plain numbers: export.py writes it for the website
TUBE_TOL = None                                 # set by export.py: how far a swept wire may stray when points are dropped, mm


def mat(name: str, colour: str = "#888888", rough: float = 0.5, metal: float = 0.0, *, coat: float = 0.0,
        coat_rough: float = 0.1, trans: float = 0.0, ior: float = 1.5, sss: float = 0.0,
        sss_radius=(1.0, 1.0, 1.0), sss_scale: float = 1.0, aniso: float = 0.0, spec: float = 0.5,
        emit: float = 0.0, bump: tuple[float, float] | None = None, rough_noise: float = 0.0,
        alpha: float = 1.0, radial: bool = False) -> bpy.types.Material:
    """A cached Principled material. bump = (feature size mm, height mm)."""
    if name in _MATS:
        return _MATS[name]
    SPECS[name] = {k: v for k, v in dict(colour=colour, rough=rough, metal=metal, coat=coat, coatRough=coat_rough, trans=trans, ior=ior, sss=sss, aniso=aniso, radial=radial, bump=bump).items() if v or k in ("colour", "rough", "metal")}
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    c = srgb(colour)
    b.inputs["Base Color"].default_value = c
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["IOR"].default_value = ior
    b.inputs["Specular IOR Level"].default_value = spec
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = coat_rough
    b.inputs["Transmission Weight"].default_value = trans
    b.inputs["Subsurface Weight"].default_value = sss
    b.inputs["Subsurface Radius"].default_value = sss_radius
    b.inputs["Subsurface Scale"].default_value = sss_scale
    b.inputs["Anisotropic"].default_value = aniso
    b.inputs["Alpha"].default_value = alpha
    if emit:
        b.inputs["Emission Color"].default_value = c
        b.inputs["Emission Strength"].default_value = emit
    if radial:                                    # turned on a lathe about the part's own z
        tg = nt.nodes.new("ShaderNodeTangent")
        tg.direction_type, tg.axis = "RADIAL", "Z"
        nt.links.new(tg.outputs[0], b.inputs["Tangent"])
    if bump or rough_noise:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        n = nt.nodes.new("ShaderNodeTexNoise")
        size = bump[0] if bump else 1.0
        n.inputs["Scale"].default_value = 1.0 / size
        n.inputs["Detail"].default_value = 4.0
        nt.links.new(tc.outputs["Object"], n.inputs["Vector"])
        if bump:
            bp = nt.nodes.new("ShaderNodeBump")
            bp.inputs["Distance"].default_value = bump[1]
            nt.links.new(n.outputs["Fac"], bp.inputs["Height"])
            nt.links.new(bp.outputs["Normal"], b.inputs["Normal"])
        if rough_noise:
            mr = nt.nodes.new("ShaderNodeMapRange")
            mr.inputs["To Min"].default_value = max(0.02, rough - rough_noise)
            mr.inputs["To Max"].default_value = min(1.0, rough + rough_noise)
            nt.links.new(n.outputs["Fac"], mr.inputs["Value"])
            nt.links.new(mr.outputs["Result"], b.inputs["Roughness"])
    _MATS[name] = m
    return m


def tex_mat(name: str, stem: str, *, rough: float = 0.4, coat: float = 0.0, bump: float = 0.03) -> bpy.types.Material:
    """Principled driven by art.py's maps: <stem>_col.png, _orm.png (G rough, B metal), _h.png."""
    if name in _MATS:
        return _MATS[name]
    SPECS[name] = {"tex": stem, "coat": coat, "coatRough": .12, "relief": bump if (TEX / f"{stem}_h.png").exists() else 0}
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]

    def img(suffix: str, colour: bool):
        p = TEX / f"{stem}_{suffix}.png"
        i = bpy.data.images.load(str(p), check_existing=True)
        i.colorspace_settings.name = "sRGB" if colour else "Non-Color"
        n = nt.nodes.new("ShaderNodeTexImage")
        n.image = i
        n.interpolation = "Cubic"
        return n

    nt.links.new(img("col", True).outputs["Color"], b.inputs["Base Color"])
    orm = img("orm", False)
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], b.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], b.inputs["Metallic"])
    if (TEX / f"{stem}_h.png").exists():
        h = img("h", False)
        bp = nt.nodes.new("ShaderNodeBump")
        bp.inputs["Distance"].default_value = bump
        nt.links.new(h.outputs["Color"], bp.inputs["Height"])
        nt.links.new(bp.outputs["Normal"], b.inputs["Normal"])
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = 0.12
    _MATS[name] = m
    return m


# --- objects -------------------------------------------------------------------
def _finish(o: bpy.types.Object, material=None, angle: float = 32.0) -> bpy.types.Object:
    me = o.data
    if material is not None and not me.materials:
        me.materials.append(material)
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.set_sharp_from_angle(angle=math.radians(angle))
    me.update()
    return o


def obj(name: str, verts, faces, material=None, angle: float = 32.0) -> bpy.types.Object:
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.validate()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return _finish(o, material, angle)


def apply_mods(o: bpy.types.Object, angle: float = 32.0) -> bpy.types.Object:
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    old = o.data
    o.modifiers.clear()
    if o.type != "MESH":
        n = bpy.data.objects.new(o.name, me)
        n.matrix_world = o.matrix_world
        bpy.context.collection.objects.link(n)
        bpy.data.objects.remove(o)
        o = n
    else:
        o.data = me
        if old.users == 0:
            bpy.data.meshes.remove(old)
    return _finish(o, None, angle)


def bevel(o, width: float, seg: int = 2, limit: float = 40.0):
    b = o.modifiers.new("b", "BEVEL")
    b.width, b.segments = width, seg
    b.limit_method, b.angle_limit = "ANGLE", math.radians(limit)
    b.harden_normals = False
    return apply_mods(o)


def box(name, size, loc=(0, 0, 0), material=None, r: float = 0.0, seg: int = 2):
    """Box centred on loc in x,y and z."""
    x, y, z = (s / 2 for s in size)
    v = [(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z), (-x, -y, z), (x, -y, z), (x, y, z), (-x, y, z)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    o = obj(name, v, f, material)
    if r:
        o = bevel(o, r, seg)
    bake(o, Matrix.Translation(loc))
    return o


def bake(o, m: Matrix):
    """Apply a transform to the mesh data, leaving the object at identity."""
    o.data.transform(m)
    if m.determinant() < 0:
        o.data.flip_normals()
    o.data.update()
    return o


def lathe(name, profile, material=None, seg: int = 48, angle: float = 32.0, axis: str = "z", loc=(0, 0, 0)):
    """Revolve (r, z) pairs. Open ends on the axis are closed; closed loops stay closed."""
    vs, fs, rings = [], [], []
    for r, z in profile:
        if r < 1e-6:
            rings.append([len(vs)])
            vs.append((0, 0, z))
        else:
            rings.append(list(range(len(vs), len(vs) + seg)))
            vs += [(r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg), z) for i in range(seg)]
    for a, b in zip(rings, rings[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            if len(a) == 1 and len(b) == 1:
                break
            if len(a) == 1:
                fs.append((a[0], b[j], b[i]))
            elif len(b) == 1:
                fs.append((a[i], a[j], b[0]))
            else:
                fs.append((a[i], a[j], b[j], b[i]))
    o = obj(name, vs, fs, material, angle)
    if axis == "x":
        bake(o, Matrix.Rotation(math.pi / 2, 4, "Y"))
    elif axis == "y":
        bake(o, Matrix.Rotation(-math.pi / 2, 4, "X"))
    fix_normals(o)
    bake(o, Matrix.Translation(loc))
    return o


def fix_normals(o):
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(o.data)
    bm.free()
    return o


def cyl(name, r, h, loc=(0, 0, 0), material=None, axis="z", seg=40, ch: float = 0.0):
    """Cylinder centred on loc, with a chamfer ch on both rims."""
    if ch:
        p = [(0, -h / 2), (r - ch, -h / 2), (r, -h / 2 + ch), (r, h / 2 - ch), (r - ch, h / 2), (0, h / 2)]
    else:
        p = [(0, -h / 2), (r, -h / 2), (r, h / 2), (0, h / 2)]
    return lathe(name, p, material, seg, axis=axis, loc=loc)


def circle(cx, cy, r, n=24):
    return [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]


def rrect(w, h, r=0.0, cx=0.0, cy=0.0, n=6):
    if r <= 0:
        return [(cx - w / 2, cy - h / 2), (cx + w / 2, cy - h / 2), (cx + w / 2, cy + h / 2), (cx - w / 2, cy + h / 2)]
    p = []
    for sx, sy, a0 in ((1, -1, -90), (1, 1, 0), (-1, 1, 90), (-1, -1, 180)):
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            p.append((cx + sx * (w / 2 - r) + r * math.cos(a), cy + sy * (h / 2 - r) + r * math.sin(a)))
    return p


def plate(name, outer, holes, z0, z1, material=None, side=None, r: float = 0.0, seg=1, uv=None, bottom=None):
    """Extrude a 2D outline with holes. Slots: 0 top, 1 side, 2 bottom. uv=(x0,y0,w,h) maps faces planar."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions, cu.fill_mode = "2D", "BOTH"
    for loop in [outer, *holes]:
        sp = cu.splines.new("POLY")
        sp.points.add(len(loop) - 1)
        for q, (x, y) in zip(sp.points, loop):
            q.co = (x, y, 0, 1)
        sp.use_cyclic_u = True
    cu.extrude = (z1 - z0) / 2 - r
    if r:
        cu.bevel_depth, cu.bevel_resolution, cu.offset = r, seg, -r
    o = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(o)
    o = apply_mods(o)
    bake(o, Matrix.Translation((0, 0, (z0 + z1) / 2)))
    me = o.data
    me.materials.clear()
    for m in (material, side or material, bottom or side or material):
        me.materials.append(m)
    layer = me.uv_layers.new(name="UVMap") if not me.uv_layers else me.uv_layers[0]
    x0, y0, w, h = uv or (0, 0, 1, 1)
    for p in me.polygons:
        p.material_index = 0 if p.normal.z > 0.7 else 2 if p.normal.z < -0.7 else 1
        for li in p.loop_indices:
            c = me.vertices[me.loops[li].vertex_index].co
            layer.data[li].uv = ((c.x - x0) / w, (c.y - y0) / h)
    return o


def smooth_path(pts, step: float = 0.6, tension: float = 0.5, counts=None):
    """Centripetal Catmull-Rom through pts, resampled at roughly `step` mm (or `counts[i]` pieces between points i and i + 1)."""
    P = [V(p) for p in pts]
    if len(P) < 3:
        n = max(2, int((P[1] - P[0]).length / step))
        return [P[0].lerp(P[1], i / n) for i in range(n + 1)]
    P = [P[0] * 2 - P[1], *P, P[-1] * 2 - P[-2]]
    out = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1:i + 3]
        t = [0.0]
        for a, b in ((p0, p1), (p1, p2), (p2, p3)):
            t.append(t[-1] + max(1e-4, (b - a).length ** tension))
        n = counts[i - 1] if counts else max(3, int((p2 - p1).length / step))
        for k in range(n):
            u = t[1] + (t[2] - t[1]) * k / n
            A1 = p0 * ((t[1] - u) / (t[1] - t[0])) + p1 * ((u - t[0]) / (t[1] - t[0]))
            A2 = p1 * ((t[2] - u) / (t[2] - t[1])) + p2 * ((u - t[1]) / (t[2] - t[1]))
            A3 = p2 * ((t[3] - u) / (t[3] - t[2])) + p3 * ((u - t[2]) / (t[3] - t[2]))
            B1 = A1 * ((t[2] - u) / (t[2] - t[0])) + A2 * ((u - t[0]) / (t[2] - t[0]))
            B2 = A2 * ((t[3] - u) / (t[3] - t[1])) + A3 * ((u - t[1]) / (t[3] - t[1]))
            out.append(B1 * ((t[2] - u) / (t[2] - t[1])) + B2 * ((u - t[1]) / (t[2] - t[1])))
    out.append(P[-2])
    return out


def frames(path):
    """Parallel-transport frames: (tangent, normal, binormal) per point, no Frenet flips."""
    T = []
    for i in range(len(path)):
        a, b = path[max(0, i - 1)], path[min(len(path) - 1, i + 1)]
        T.append((b - a).normalized())
    ref = V((0, 0, 1)) if abs(T[0].z) < 0.9 else V((1, 0, 0))
    n = (ref - T[0] * ref.dot(T[0])).normalized()
    out = [(T[0], n, T[0].cross(n))]
    for i in range(1, len(T)):
        q = T[i - 1].rotation_difference(T[i])
        n = q @ n
        n = (n - T[i] * n.dot(T[i])).normalized()
        out.append((T[i], n, T[i].cross(n)))
    return out


def thin(path, tol, longest=6.0):
    """Drop points a straight piece can stand in for."""
    out, i = [path[0]], 0
    while i < len(path) - 1:
        j = i + 1
        while j + 1 < len(path) and (path[j + 1] - path[i]).length < longest:
            a, d = path[i], path[j + 1] - path[i]
            u = d.normalized()
            if max(((p - a) - u * (p - a).dot(u)).length for p in path[i + 1:j + 1]) > tol:
                break
            j += 1
        out.append(path[j]); i = j
    return out


def tube(name, path, r, material=None, sides: int = 14, caps=True):
    """Sweep a circle. r is a radius or a function of (arc fraction). UV.x is arc length 0..1."""
    if TUBE_TOL and not callable(r):
        path = thin(path, TUBE_TOL)
    fr = frames(path)
    L = [0.0]
    for a, b in zip(path, path[1:]):
        L.append(L[-1] + (b - a).length)
    total = L[-1] or 1.0
    vs, fs = [], []
    for p, (t, n, b), l in zip(path, fr, L):
        rr = r(l / total, l) if callable(r) else r
        for k in range(sides):
            a = 2 * math.pi * k / sides
            vs.append(p + (n * math.cos(a) + b * math.sin(a)) * rr)
    m = len(path)
    for i in range(m - 1):
        for k in range(sides):
            j = (k + 1) % sides
            fs.append((i * sides + k, i * sides + j, (i + 1) * sides + j, (i + 1) * sides + k))
    if caps:
        fs.append(tuple(reversed(range(sides))))
        fs.append(tuple((m - 1) * sides + k for k in range(sides)))
    o = obj(name, vs, fs, material, 50)
    uv = o.data.uv_layers.new(name="UVMap")
    for p in o.data.polygons:
        for li in p.loop_indices:
            vi = o.data.loops[li].vertex_index
            uv.data[li].uv = (L[vi // sides] / total, (vi % sides) / sides)
    fix_normals(o)
    return o


def join(name, objs):
    objs = [o for o in objs if o is not None]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = o.data.name = name
    uvs = o.data.uv_layers
    if uvs and not any(u.active_render for u in uvs):       # joining onto a mesh without UVs leaves no active map
        uvs[0].active_render = True
        uvs.active_index = 0
    return o


def boolean(o, cutters, op="DIFFERENCE"):
    for c in cutters:
        m = o.modifiers.new("c", "BOOLEAN")
        m.object, m.operation, m.solver = c, op, "EXACT"
        o = apply_mods(o)
        bpy.data.objects.remove(c, do_unlink=True)
    return o


def stl(name, file, material=None, angle=30.0):
    bpy.ops.wm.stl_import(filepath=str(MESHES / file))
    o = bpy.context.selected_objects[0]
    o.name = o.data.name = name
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-4)
    bm.to_mesh(o.data)
    bm.free()
    o.data.materials.clear()
    return _finish(o, material, angle)
