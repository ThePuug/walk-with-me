"""Small modelling helpers for Blender: walls, windows, doors, cupboards, cloth, light. All lengths are metres, +y is north, +z is up."""
import math
import os
import random
from contextlib import contextmanager

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.geometry import tessellate_polygon

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT_DIR, "assets")
RNG = random.Random(7)


class Ctx:
    floors = ()      # finished floor heights, for cupboard plinths
    root = None      # parent empty, house axes
    col = None       # current collection


def collection(name, parent):
    c = bpy.data.collections.new(name)
    parent.children.link(c)
    return c


# ---------------------------------------------------------------- materials
def _bsdf(m):
    m.use_nodes = True
    return next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def flat(name, rgb, rough=0.6, metal=0.0, emit=0.0, coat=0.0):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    b = _bsdf(m)
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = (*rgb, 1)
        b.inputs["Emission Strength"].default_value = emit
    return m


def tex(name, asset, size, tint=(1, 1, 1), bump=0.35, vertical=False, own=False, rough_add=0.0, view=(0.5, 0.45, 0.4), mono=None, uv=False, span=(.05, .55, .72, 1.12)):
    """Box-projected CC0 texture, `size` metres per tile. own=True follows the object, otherwise the house axes. uv=True: laid by the mesh itself.

    mono = a colour: the picture is dyed with it; span = from which to which brightness of the picture, and how dark and light that becomes."""
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*view, 1)
    b = _bsdf(m)
    nt = m.node_tree
    N, L = nt.nodes.new, nt.links.new
    tc = N("ShaderNodeTexCoord")
    if not own:
        tc.object = Ctx.root
    vec = tc.outputs["UV" if uv else "Object"]
    if vertical:                       # turn horizontal boards upright on both wall directions
        s = N("ShaderNodeSeparateXYZ")
        L(vec, s.inputs[0])
        a = N("ShaderNodeMath")
        L(s.outputs[0], a.inputs[0])
        L(s.outputs[1], a.inputs[1])
        c = N("ShaderNodeCombineXYZ")
        L(s.outputs[2], c.inputs[0])
        L(s.outputs[2], c.inputs[1])
        L(a.outputs[0], c.inputs[2])
        vec = c.outputs[0]
    mp = N("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1 / size,) * 3
    L(vec, mp.inputs[0])

    def img(kind, data):
        p = os.path.join(ASSETS, "textures", asset, f"{asset}_{kind}.jpg")
        if not os.path.exists(p):
            return None
        t = N("ShaderNodeTexImage")
        t.image = bpy.data.images.load(p, check_existing=True)
        if not uv:
            t.projection, t.projection_blend = "BOX", 0.2
        if data:
            t.image.colorspace_settings.name = "Non-Color"
        L(mp.outputs[0], t.inputs[0])
        return t.outputs[0]

    col = img("diff", False)
    if mono:                           # keep only the weave of the photo and dye it
        bw, mr, mx = N("ShaderNodeRGBToBW"), N("ShaderNodeMapRange"), N("ShaderNodeMix")
        L(col, bw.inputs[0])
        L(bw.outputs[0], mr.inputs[0])
        for k, v in enumerate(span, 1):
            mr.inputs[k].default_value = v
        mx.data_type, mx.blend_type = "RGBA", "MULTIPLY"
        mx.inputs[0].default_value = 1
        mx.inputs[6].default_value = (*mono, 1)
        L(mr.outputs[0], mx.inputs[7])
        col = mx.outputs[2]
    elif tuple(tint) != (1, 1, 1):
        mx = N("ShaderNodeMix")
        mx.data_type, mx.blend_type = "RGBA", "MULTIPLY"
        mx.inputs[0].default_value = 1
        L(col, mx.inputs[6])
        mx.inputs[7].default_value = (*tint, 1)
        col = mx.outputs[2]
    L(col, b.inputs["Base Color"])
    r = img("rough", True)
    if r:
        ad = N("ShaderNodeMath")
        ad.use_clamp = True
        ad.inputs[1].default_value = rough_add
        L(r, ad.inputs[0])
        L(ad.outputs[0], b.inputs["Roughness"])
    h = img("disp", True)
    if h and bump:
        bp = N("ShaderNodeBump")
        bp.inputs["Strength"].default_value = bump
        bp.inputs["Distance"].default_value = 0.03
        L(h, bp.inputs["Height"])
        L(bp.outputs[0], b.inputs["Normal"])
    return m


def glass(name, tint=(1, 1, 1), rough=0.0):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (0.6, 0.75, 0.8, 0.25)
    b = _bsdf(m)
    b.inputs["Base Color"].default_value = (*tint, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Transmission Weight"].default_value = 1
    b.inputs["IOR"].default_value = 1.12        # thin pane: little refraction, soft reflection
    nt = m.node_tree
    N, L = nt.nodes.new, nt.links.new
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    lp, tr, mx = N("ShaderNodeLightPath"), N("ShaderNodeBsdfTransparent"), N("ShaderNodeMixShader")
    L(lp.outputs["Is Shadow Ray"], mx.inputs[0])
    L(b.outputs[0], mx.inputs[1])
    L(tr.outputs[0], mx.inputs[2])
    L(mx.outputs[0], out.inputs[0])
    return m


# ---------------------------------------------------------------- geometry
def add(name, me, loc=(0, 0, 0), rot=0.0, bevel=0.0, seg=2, smooth=False, col=None):
    o = bpy.data.objects.new(name, me)
    (col or Ctx.col).objects.link(o)
    o.parent = Ctx.root
    o.location = loc
    o.rotation_euler[2] = rot
    if bevel:
        md = o.modifiers.new("Bevel", "BEVEL")
        md.width, md.segments, md.limit_method = bevel, seg, "ANGLE"
    if smooth or bevel:
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
        if bevel:
            wn = o.modifiers.new("Weighted normals", "WEIGHTED_NORMAL")
            wn.keep_sharp = True
    return o


QF = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def _bx(b):
    x0, x1, y0, y1, z0, z1 = b
    return [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]


def boxes(name, lst, mat, bevel=0.0, seg=2, origin=None, rot=0.0, mats=None, col=None):
    """One object from many boxes (x0,x1,y0,y1,z0,z1). With `origin`, boxes are given relative to it."""
    lst = [(min(b[0], b[1]), max(b[0], b[1]), min(b[2], b[3]), max(b[2], b[3]), min(b[4], b[5]), max(b[4], b[5])) for b in lst]
    if origin is None:
        a = np.array(lst)
        c = np.array([(a[:, 0].min() + a[:, 1].max()) / 2, (a[:, 2].min() + a[:, 3].max()) / 2, a[:, 4].min()])
    else:
        c = np.zeros(3)
    v, f = [], []
    for b in lst:
        k = len(v)
        v += [tuple(np.array(p) - c) for p in _bx(b)]
        f += [tuple(k + i for i in q) for q in QF]
    me = bpy.data.meshes.new(name)
    me.from_pydata(v, [], f)
    for m in (mats[0] if mats else [mat]):
        me.materials.append(m)
    if mats:
        me.polygons.foreach_set("material_index", [i for i in mats[1] for _ in range(6)])
    return add(name, me, origin if origin is not None else tuple(c), rot, bevel, seg, col=col)


def box(name, x0, x1, y0, y1, z0, z1, mat, bevel=0.0, seg=2, **k):
    return boxes(name, [(x0, x1, y0, y1, z0, z1)], mat, bevel, seg, **k)


def solid(name, verts, faces, mat, **k):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    me.materials.append(mat)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return add(name, me, **k)


def shape(name, outer, holes, thick, mat, O, U, V, **k):
    """Polygon with holes in the plane O + u*U + v*V, extruded by `thick` along U x V."""
    O, U, V = Vector(O), Vector(U).normalized(), Vector(V).normalized()
    W = U.cross(V) * thick
    loops = [list(outer)] + [list(h) for h in holes]
    tri = tessellate_polygon([[Vector((p[0], p[1], 0)) for p in l] for l in loops])
    flat_ = [p for l in loops for p in l]
    n = len(flat_)
    a = [O + U * p[0] + V * p[1] for p in flat_]
    v = a + [p + W for p in a]
    f = [tuple(t) for t in tri] + [tuple(i + n for i in reversed(t)) for t in tri]
    s = 0
    for l in loops:
        c = len(l)
        f += [(s + i, s + (i + 1) % c, n + s + (i + 1) % c, n + s + i) for i in range(c)]
        s += c
    ctr = sum(v, Vector()) / len(v)
    return solid(name, [p - ctr for p in v], f, mat, loc=ctr, **k)


def rect(a0, a1, b0, b1):
    return [(a0, b0), (a1, b0), (a1, b1), (a0, b1)]


def wall_x(name, y, t, outer, holes, mat, **k):
    """Wall running along x, front face at y, thickness t toward +y; polygon coords are (x, z)."""
    return shape(name, outer, holes, -t, mat, (0, y, 0), (1, 0, 0), (0, 0, 1), **k)


def wall_y(name, x, t, outer, holes, mat, **k):
    """Wall running along y, face at x, thickness t toward +x; polygon coords are (y, z)."""
    return shape(name, outer, holes, t, mat, (x, 0, 0), (0, 1, 0), (0, 0, 1), **k)


def cyl(name, r, z0, z1, mat, xy=(0, 0), r2=None, seg=32, axis="Z", bevel=0.0, col=None):
    r2 = r if r2 is None else r2
    h = z1 - z0
    v = [(R * math.cos(2 * math.pi * i / seg), R * math.sin(2 * math.pi * i / seg), z) for R, z in ((r, 0), (r2, h)) for i in range(seg)]
    f = [(i, (i + 1) % seg, seg + (i + 1) % seg, seg + i) for i in range(seg)] + [tuple(reversed(range(seg))), tuple(range(seg, 2 * seg))]
    me = bpy.data.meshes.new(name)
    me.from_pydata(v, [], f)
    me.materials.append(mat)
    me.polygons.foreach_set("use_smooth", [i < seg for i in range(seg + 2)])
    o = add(name, me, (*xy, z0), col=col)
    if axis == "X":
        o.rotation_euler = (0, math.pi / 2, 0)
    if axis == "Y":
        o.rotation_euler = (math.pi / 2, 0, 0)
    return o


def tube(name, pts, r, mat, res=3, cyclic=False, col=None):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution = "3D", r, res
    s = cu.splines.new("POLY")
    s.points.add(len(pts) - 1)
    for p, q in zip(s.points, pts):
        p.co = (*q, 1)
    s.use_cyclic_u = cyclic
    cu.materials.append(mat)
    o = bpy.data.objects.new(name, cu)
    (col or Ctx.col).objects.link(o)
    o.parent = Ctx.root
    return o


def bars(name, x0, y0, x1, y1, z, h, mat, gap=0.11, top=None):
    """Slim metal railing with vertical bars between two points."""
    d = np.array([x1 - x0, y1 - y0], float)
    L_ = np.hypot(*d)
    a = math.atan2(d[1], d[0])
    n = max(1, int(L_ / gap))
    b = [(i * L_ / n - .006, i * L_ / n + .006, -.006, .006, 0.08, h - .03) for i in range(1, n)]
    b += [(0, L_, -.012, .012, .06, .085), (0, .03, -.015, .015, 0, h), (L_ - .03, L_, -.015, .015, 0, h)]
    boxes(name, b, mat, origin=(x0, y0, z), rot=a)
    boxes(name + " top rail", [(-.01, L_ + .01, -.03, .03, h - .03, h + .01)], top or mat, origin=(x0, y0, z), rot=a, bevel=.006)


def light(name, kind, loc, power, color=(1, .82, .62), size=.1, target=None, size_y=None):
    L_ = bpy.data.lights.new(name, kind)
    L_.energy, L_.color = power, color
    if kind == "AREA":
        L_.size = size
        if size_y:
            L_.shape, L_.size_y = "RECTANGLE", size_y
    else:
        L_.shadow_soft_size = size
    o = bpy.data.objects.new(name, L_)
    Ctx.col.objects.link(o)
    o.parent = Ctx.root
    o.location = loc
    if target:
        o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    if kind == "SPOT":
        L_.spot_size = math.radians(95)
        L_.spot_blend = .6
    return o


# ---------------------------------------------------------------- parts that open
def slider(o, key, text, value=0.0):
    o[key] = value
    o.id_properties_ui(key).update(min=0.0, max=1.0, soft_min=0.0, soft_max=1.0, description=text)


def drive(o, path, idx, ctrl, expr, key="open"):
    d = (o.driver_add(path) if idx < 0 else o.driver_add(path, idx)).driver
    v = d.variables.new()
    v.name = "v"
    v.targets[0].id, v.targets[0].data_path = ctrl, f'["{key}"]'
    d.expression = expr


@contextmanager
def opens(name, pivot, turn=None, slide=None, at=0.0, ctrl=None):
    """Whatever is made inside this block is one moving part. Build it shut.

    turn = (axis, degrees) about `pivot`, or slide = (dx, dy, dz). An Empty called `name` carries the property 'open'
    (0 shut, 1 open); the browser viewer finds it by that property. ctrl = another such Empty that moves this part as well."""
    col, up = Ctx.col, Ctx.root
    before = set(col.objects)
    e = bpy.data.objects.new(name, None)
    e.empty_display_type, e.empty_display_size = "PLAIN_AXES", .06
    e.parent, e.location, e.rotation_mode = up, pivot, "XYZ"
    if ctrl is None:
        slider(e, "open", "0 = shut, 1 = open", at)
    yield e
    col.objects.link(e)
    for o in col.objects:
        if o not in before and o is not e and o.parent == up:
            o.parent = e
            o.matrix_parent_inverse = Matrix.Translation(-Vector(pivot))
    if turn:
        drive(e, "rotation_euler", "XYZ".index(turn[0]), ctrl or e, f"radians({turn[1]:.4f})*v")
    for i, d in enumerate(slide or ()):
        if d:
            drive(e, "location", i, ctrl or e, f"{pivot[i]:.5f}+{d:.5f}*v")


SIDES = {"S": ((1, 0), (0, -1)), "N": ((1, 0), (0, 1)), "W": ((0, 1), (-1, 0)), "E": ((0, 1), (1, 0))}      # along the front, out of the front


def swing(name, face, front, p0, p1, hinge=0, deg=90, **k):
    """A door in a front that looks to `face`: hinged at p0 (hinge=0) or p1 on its front edge. Up to 90 degrees it stays clear of its neighbours."""
    (ux, uy), (nx, ny) = SIDES[face]
    h = p1 if hinge else p0
    s = (ux * ny - uy * nx) * (-1 if hinge else 1)
    return opens(name, (h, front, 0) if ux else (front, h, 0), turn=("Z", s * deg), **k)


def pull(name, face, dist, **k):
    """A drawer in a front that looks to `face`."""
    n = SIDES[face][1]
    return opens(name, (0, 0, 0), slide=(n[0] * dist, n[1] * dist, 0), **k)


def tip(name, face, front, z, deg=85, **k):
    """A flap hinged at its lower edge: oven, dishwasher."""
    nx, ny = SIDES[face][1]
    return opens(name, (0, front, z) if ny else (front, 0, z), turn=("X", -ny * deg) if ny else ("Y", nx * deg), **k)


def lift(name, face, front, z, deg=80, **k):
    """A flap hinged at its upper edge."""
    nx, ny = SIDES[face][1]
    return opens(name, (0, front, z) if ny else (front, 0, z), turn=("X", ny * deg) if ny else ("Y", -nx * deg), **k)


def pocket(o, *cuts, by=()):
    """Hollows out a solid body. cuts = boxes (x0, x1, y0, y1, z0, z1) in the coordinates everything else is given in; by = other cutters."""
    tools = ([boxes("_cut", cuts, None)] if cuts else []) + list(by)
    was = [(m, m.show_viewport) for m in o.modifiers]
    for m, _ in was:
        m.show_viewport = False
    for c in tools:
        m = o.modifiers.new("cut", "BOOLEAN")
        m.operation, m.solver, m.object, m.use_self = "DIFFERENCE", "EXACT", c, True
    bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    n, k = len(o.data.materials), 0
    while len(me.materials) > n:                   # the cutter brings an empty slot along
        me.materials.pop(index=len(me.materials) - 1)
    ix = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("material_index", ix)
    me.polygons.foreach_set("material_index", np.minimum(ix, max(0, n - 1)))
    if any(m.type == "BEVEL" for m, _ in was):
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    old = o.data
    for m in [m for m in o.modifiers if m.type == "BOOLEAN"]:
        o.modifiers.remove(m)
    o.data = me
    me.name = o.name
    bpy.data.meshes.remove(old)
    for c in tools:
        bpy.data.objects.remove(c, do_unlink=True)
    for m, v in was:
        m.show_viewport = v
    return o


def on_face(face, p0, p1, d0, d1, z0, z1, front):
    """Box on a front: p along it, d outwards from the plane `front`."""
    n = SIDES[face][1]
    a, b = sorted((front + (n[0] + n[1]) * d0, front + (n[0] + n[1]) * d1))
    return (p0, p1, a, b, z0, z1) if n[1] else (a, b, p0, p1, z0, z1)


def hollow(x0, x1, y0, y1, z0, z1, face, t=.018, shelves=(), posts=(), back=.010, lid=True):
    """Boxes of an empty cupboard that is open towards `face`. shelves = heights, posts = places of upright dividers, lid=False leaves the top open for a sink."""
    along = face in "SN"
    a0, a1, d0, d1 = (x0, x1, y0, y1) if along else (y0, y1, x0, x1)
    f = (lambda p0, p1, q0, q1, c0, c1: (p0, p1, q0, q1, c0, c1)) if along else (lambda p0, p1, q0, q1, c0, c1: (q0, q1, p0, p1, c0, c1))
    low = face in "SW"                               # the front is at the lower coordinate
    b0, b1 = (d1 - back, d1) if low else (d0, d0 + back)
    i0, i1 = (d0, d1 - back) if low else (d0 + back, d1)
    out = [f(a0, a0 + t, d0, d1, z0, z1), f(a1 - t, a1, d0, d1, z0, z1), f(a0 + t, a1 - t, d0, d1, z0, z0 + t), f(a0 + t, a1 - t, b0, b1, z0 + t, z1 - (t if lid else 0))] + ([f(a0 + t, a1 - t, d0, d1, z1 - t, z1)] if lid else [])
    k0, k1 = (i0 + .02, i1) if low else (i0, i1 - .02)
    cuts = [a0 + t, *[c for p in posts for c in (p - t / 2, p + t / 2)], a1 - t]
    out += [f(p - t / 2, p + t / 2, k0, k1, z0 + t, z1 - t) for p in posts]
    out += [f(p0, p1, k0, k1, z, z + t) for z in shelves for p0, p1 in zip(cuts[::2], cuts[1::2])]
    return out


def tray(name, face, p0, p1, front, depth, z0, z1, mat, t=.012):
    """Drawer box behind a front; build it inside `pull`."""
    boxes(name + " drawer inside", [on_face(face, p0, p1, -depth, -.001, z0, z0 + t, front), on_face(face, p0, p0 + t, -depth, -.001, z0 + t, z1, front), on_face(face, p1 - t, p1, -depth, -.001, z0 + t, z1, front), on_face(face, p0 + t, p1 - t, -depth, -depth + t, z0 + t, z1, front)], mat)


# ---------------------------------------------------------------- turned and hollowed pieces
def rings(name, R, mat, cap=True, smooth=True, closed=False, **k):
    """Skin over a row of rings with equal numbers of points."""
    n, v, f = len(R[0]), [p for r in R for p in r], []
    m = len(R)
    for i in range(m if closed else m - 1):
        a, b = i * n, ((i + 1) % m) * n
        f += [(a + j, a + (j + 1) % n, b + (j + 1) % n, b + j) for j in range(n)]
    if cap and not closed:
        f += [tuple(reversed(range(n))), tuple(range((m - 1) * n, m * n))]
    return solid(name, v, f, mat, smooth=smooth, **k)


def crease(o, deg=38):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for e in bm.edges:
        e.smooth = not (e.is_manifold and e.calc_face_angle(0) > math.radians(deg))
    bm.to_mesh(o.data)
    bm.free()
    return o


def lathe(name, prof, mat, x=0, y=0, z=0, seg=28, square=False):
    """Turned piece from (radius, height) pairs."""
    R = [[(x + r * math.cos(2 * math.pi * j / seg), y + r * math.sin(2 * math.pi * j / seg), z + h) for j in range(seg)] for r, h in prof]
    return crease(rings(name, R, mat))


BOWL = [(0, 0), (.055, 0), (.075, .003), (.118, .024), (.162, .062), (.196, .108), (.214, .146), (.212, .149), (.200, .149), (.197, .146), (.180, .110), (.147, .068), (.105, .036), (.060, .021), (0, .018)]


def stone_bowl(name, x, y, z, r, mat, metal):
    """Round basin turned from one stone, with its drain. Returns the height of the rim."""
    k = r / .214
    lathe(name, [(a * k, b * k) for a, b in BOWL], mat, x, y, z, 44)
    lathe(name + " drain", [(0, .006), (.022, .006), (.027, 0)][::-1], metal, x, y, z + .018 * k, 24)
    return z + .149 * k


def stone_trough(name, x0, x1, y0, y1, z0, z1, mat, metal, r=.05, wall=.02):
    """Sink hollowed out of one stone. x0..y1 = its opening, z1 = its rim, z0 = the bottom of the hollow."""
    def ring(grow, rad_, z, n=7):
        a, b, c, d, p = x0 - grow, x1 + grow, y0 - grow, y1 + grow, []
        for cx, cy, a0 in ((b - rad_, d - rad_, 0), (a + rad_, d - rad_, 90), (a + rad_, c + rad_, 180), (b - rad_, c + rad_, 270)):
            p += [(cx + rad_ * math.cos(math.radians(a0 + 90 * k / (n - 1))), cy + rad_ * math.sin(math.radians(a0 + 90 * k / (n - 1))), z) for k in range(n)]
        return p
    m = min(x1 - x0, y1 - y0) / 2
    crease(rings(name, [ring(wall, r + wall, z0 - wall), ring(wall, r + wall, z1), ring(0, r, z1), ring(-.004, r, z0 + .05), ring(-.012, r, z0 + .020), ring(-.035, r, z0 + .004), ring(-m + .03, .028, z0 - .004)], mat), 50)
    lathe(name + " drain", [(0, .005), (.036, .005), (.042, 0)][::-1], metal, (x0 + x1) / 2, (y0 + y1) / 2, z0 - .005, 28)


class Parts:
    """Collects small shapes and makes one object of them: a tap, a latch, a row of jars."""

    def __init__(self):
        self.v, self.f, self.m = [], [], []

    def rings(self, R, cap=True, closed=False, mat=0):
        """Skin over rows of points. cap = close both ends; "first" or "last" closes only that one."""
        n, m, k = len(R[0]), len(R), len(self.v)
        self.v += [tuple(p) for r in R for p in r]
        f = [(k + i * n + j, k + i * n + (j + 1) % n, k + (i + 1) % m * n + (j + 1) % n, k + (i + 1) % m * n + j) for i in range(m if closed else m - 1) for j in range(n)]
        if cap and not closed:
            f += ([tuple(k + j for j in reversed(range(n)))] if cap != "last" else []) + ([tuple(k + (m - 1) * n + j for j in range(n))] if cap != "first" else [])
        self.f += f
        self.m += [mat] * len(f)
        return self

    def box(self, x0, x1, y0, y1, z0, z1, mat=0):
        k = len(self.v)
        self.v += _bx((min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1), min(z0, z1), max(z0, z1)))
        self.f += [tuple(k + i for i in q) for q in QF]
        self.m += [mat] * 6
        return self

    def pipe(self, path, r, seg=8, closed=False, round_=0, mat=0):
        """Round bar along a path; r = one radius or one for every point. round_ = how often its corners are cut."""
        P = [Vector(q) for q in path]
        rr = list(r) if hasattr(r, "__len__") else [r] * len(P)
        for _ in range(round_):
            Q, q = [P[0]], [rr[0]]
            for i in range(len(P) - 1):
                Q += [P[i].lerp(P[i + 1], .25), P[i].lerp(P[i + 1], .75)]
                q += [rr[i] * .75 + rr[i + 1] * .25, rr[i] * .25 + rr[i + 1] * .75]
            P, rr = Q + [P[-1]], q + [rr[-1]]
        n, R, u = len(P), [], None
        for i, c in enumerate(P):
            t = (P[(i + 1) % n] - P[i - 1]) if closed else P[min(i + 1, n - 1)] - P[max(i - 1, 0)]
            t = t.normalized() if t.length > 1e-9 else Vector((0, 0, 1))
            if u is None:
                u = t.cross(Vector((0, 0, 1)) if abs(t.z) < .9 else Vector((0, 1, 0)))
            u = (u - t * u.dot(t)).normalized()     # carried along, so the bar does not twist
            w = t.cross(u)
            R.append([tuple(c + u * rr[i] * math.cos(2 * math.pi * j / seg) + w * rr[i] * math.sin(2 * math.pi * j / seg)) for j in range(seg)])
        return self.rings(R, True, closed, mat)

    def turn(self, prof, at=(0, 0, 0), axis="Z", seg=20, mat=0, cap=True):
        """Turned piece from (radius, distance along the axis). axis X, Y, Z or -X, -Y, -Z. A profile off the axis at both ends becomes a hoop.

        cap=False: only the skin, for ends that nobody sees."""
        a, s = "XYZ".index(axis[-1]), -1 if axis[0] == "-" else 1
        R = []
        for r, h in prof:
            c = []
            for j in range(seg):
                q = [0.0, 0.0, 0.0]
                q[a], q[(a + 1) % 3], q[(a + 2) % 3] = s * h, r * math.cos(2 * math.pi * j / seg), s * r * math.sin(2 * math.pi * j / seg)
                c.append((at[0] + q[0], at[1] + q[1], at[2] + q[2]))
            R.append(c)
        if not cap:
            return self.rings(R, False, False, mat)
        hoop = prof[0][0] > 1e-6 and prof[-1][0] > 1e-6
        return self.rings(R, not hoop, hoop, mat)

    def ball(self, c, r, seg=10, k=6, mat=0):
        rx, ry, rz = r if hasattr(r, "__len__") else (r, r, r)
        return self.rings([[(c[0] + rx * math.sin(t) * math.cos(2 * math.pi * j / seg), c[1] + ry * math.sin(t) * math.sin(2 * math.pi * j / seg), c[2] - rz * math.cos(t)) for j in range(seg)] for t in (max(.02, min(math.pi - .02, math.pi * i / k)) for i in range(k + 1))], mat=mat)

    def done(self, name, mats, deg=40, smooth=True, M=None, **k):
        """mats = one material, or a list that the numbers `mat` refer to."""
        mats = mats if isinstance(mats, (list, tuple)) else [mats]
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(map(float, q)) for q in self.v], [], self.f)
        for m in mats:
            me.materials.append(m)
        me.polygons.foreach_set("material_index", self.m)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        if M is not None:
            me.transform(M)
        o = add(name, me, smooth=smooth, **k)
        return crease(o, deg) if smooth else o


def oval(rx, ry, cx, cy, z=None, n=48):
    p = [(cx + rx * math.cos(2 * math.pi * i / n), cy + ry * math.sin(2 * math.pi * i / n)) for i in range(n)]
    return p if z is None else [(*q, z) for q in p]


def dee(w, d, y0, n=64):
    """D-shaped outline: straight back at y0, round front at y0 - d; n points, seen from its middle."""
    a, b = w / 2, min(.62 * w, d * .8)
    yc, cy = y0 - d + b, y0 - d * .5
    out = []
    for i in range(n):
        t = 2 * math.pi * i / n
        c, s = math.cos(t), math.sin(t)
        k = min(a / abs(c) if abs(c) > 1e-6 else 9, (y0 - cy) / s if s > 1e-6 else 9)
        if cy + k * s < yc:                        # on the round part
            A_, B_, C_ = (c / a) ** 2 + (s / b) ** 2, 2 * s * (cy - yc) / b ** 2, ((cy - yc) / b) ** 2 - 1
            k = (-B_ + math.sqrt(max(0, B_ * B_ - 4 * A_ * C_))) / (2 * A_)
        out.append((k * c, cy + k * s))
    return out


def oblong(x0, x1, y0, y1, r, z=None, n=5, mid=0):
    """Rectangle with rounded corners, counter-clockwise; n points per corner, `mid` more on every side."""
    r = min(r, (x1 - x0) / 2 - 1e-4, (y1 - y0) / 2 - 1e-4)
    p = []
    for cx, cy, a0 in ((x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180), (x1 - r, y0 + r, 270)):
        p += [(cx + r * math.cos(math.radians(a0 + 90 * k / (n - 1))), cy + r * math.sin(math.radians(a0 + 90 * k / (n - 1)))) for k in range(n)]
    if mid:
        q = []
        for i in range(len(p)):
            q.append(p[i])
            if i % n == n - 1:
                a, b = p[i], p[(i + 1) % len(p)]
                q += [(a[0] + (b[0] - a[0]) * k / (mid + 1), a[1] + (b[1] - a[1]) * k / (mid + 1)) for k in range(1, mid + 1)]
        p = q
    return p if z is None else [(*q, z) for q in p]


# ---------------------------------------------------------------- windows and doors
def window(name, axis, face, t, a0, a1, z0, z1, frame, pane, nx=1, nz=1, depth=.07, fw=.06, sill=None):
    """Framed window in a hole. axis 'x' = wall runs along x at y=face..face+t."""
    c = face + t / 2
    d0, d1 = c - depth / 2, c + depth / 2
    b = [(a0, a1, d0, d1, z0, z0 + fw), (a0, a1, d0, d1, z1 - fw, z1), (a0, a0 + fw, d0, d1, z0, z1), (a1 - fw, a1, d0, d1, z0, z1)]
    b += [(a0 + (a1 - a0) * i / nx - .025, a0 + (a1 - a0) * i / nx + .025, d0, d1, z0, z1) for i in range(1, nx)]
    b += [(a0, a1, d0 + .01, d1 - .01, z0 + (z1 - z0) * i / nz - .018, z0 + (z1 - z0) * i / nz + .018) for i in range(1, nz)]
    g = (a0 + .02, a1 - .02, c - .006, c + .006, z0 + .02, z1 - .02)
    sw = (lambda q: q) if axis == "x" else (lambda q: (q[2], q[3], q[0], q[1], q[4], q[5]))
    boxes(name + " frame", [sw(q) for q in b], frame)
    boxes(name + " glass", [sw(g)], pane)
    if sill:
        mat, side = sill
        s = (a0 - .06, a1 + .06, face - .06, face + .12, z0 - .06, z0) if side < 0 else (a0 - .06, a1 + .06, face + t - .12, face + t + .06, z0 - .06, z0)
        boxes(name + " sill", [sw(s)], mat, bevel=.008)


def lever(name, face, q, reach, z, sides, metal):
    """Door handle: a round plate and a bent bar on each side. q = its place along the door, reach = length of the bar (sign = direction),
    sides = (distance from the front, +1 out or -1 back, plane of the front)."""
    n, P = SIDES[face][1], Parts()
    k = n[0] + n[1]
    for d0, s, front in sides:
        at = lambda p, d, h=0.0: (p, front + k * (d0 + s * d), z + h) if n[1] else (front + k * (d0 + s * d), p, z + h)
        ax = ("" if k * s > 0 else "-") + ("Y" if n[1] else "X")
        P.turn([(0, -.001), (.026, -.001), (.026, .005), (.023, .008), (.012, .008), (.0095, .012), (.0095, .030), (0, .030)], at(q, 0), ax, 20)
        P.pipe([at(q, .026), at(q, .046), at(q + math.copysign(.022, reach), .050), at(q + reach, .046)], [.0095, .0095, .009, .008], 10, round_=2)
    return P.done(name, metal, 50)


def door(name, axis, c, a0, a1, z0, h, mat, metal, angle=0.0, hinge=0, t=.045, wall=.10, at=1.0):
    """Door leaf hinged at a0 (hinge=0) or a1 (hinge=1) in a wall whose centreline is c. `angle` = how far it opens (radians, sign = side).

    Shut, it lies flush with the wall on the side it opens to. It starts open (property 'open' = 1)."""
    side = (1 if angle > 0 else -1) * (-1 if hinge else 1) * (1 if axis == "x" else -1)      # which way it opens: + or - across the wall
    face = ("N" if side > 0 else "S") if axis == "x" else ("E" if side > 0 else "W")
    front, g = c + side * wall / 2, .004
    p0, p1 = a0 + g, a1 - g
    with swing(name, face, front, p0, p1, hinge, abs(math.degrees(angle)), at=at):
        boxes(name + " leaf", [on_face(face, p0, p1, -t, 0, z0 + .01, z0 + h, front)], mat, bevel=.004)
        q, s = (p0 + .06, 1) if hinge else (p1 - .06, -1)
        lever(name + " handle", face, q, s * .115, z0 + 1.01, ((0, 1, front), (-t, -1, front)), metal)


# ---------------------------------------------------------------- imported CC0 models
_SRC = {}
_MID = {}


def source(model, holder):
    if model in _SRC:
        return _SRC[model]
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ASSETS, "models", model, model + ".gltf"))
    new = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()
    parts = []
    for o in new:
        m = o.matrix_world.copy()
        for c in list(o.users_collection):
            c.objects.unlink(o)
        if o.type == "MESH":
            o.parent = None
            o.matrix_world = m
            holder.objects.link(o)
            parts.append((o.data, m, o.name))
        else:
            bpy.data.objects.remove(o)
    _SRC[model] = parts
    return parts


class Lib:
    holder = None


def place(model, x, y, z, rot=0.0, scale=1.0, part=None, center=False, name=None, col=None):
    """Linked copy of an imported model (or one of its parts). center=True drops the part's own offset."""
    P = source(model, Lib.holder)
    if part is not None:
        P = [P[part % len(P)]]
    M = Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot, 4, "Z") @ Matrix.Scale(scale, 4)
    out = []
    for me, m, nm in P:
        mm = m
        if center:
            if me.name not in _MID:                    # bounding-box middle, measured once per mesh
                k = np.empty(len(me.vertices) * 3)
                me.vertices.foreach_get("co", k)
                k = k.reshape(-1, 3) @ np.array(m.to_3x3()).T + np.array(m.translation)
                _MID[me.name] = (k.min(0) + k.max(0)) / 2
            cx, cy = _MID[me.name][:2]
            mm = Matrix.Translation((-cx, -cy, 0)) @ m
        o = bpy.data.objects.new(name or nm.split("_LOD")[0], me)
        (col or Ctx.col).objects.link(o)
        o.parent = Ctx.root
        o.matrix_local = M @ mm
        out.append(o)
    return out


# ---------------------------------------------------------------- soft furniture
def cushion(name, x, y, z, w, d, h, mat, rot=0.0, flat_=False):
    """Loose pillow: full in the middle, thin at the seam, corners like ears. It stands on z, w wide, h high, d thick; flat_=True lays it down."""
    if flat_:
        d, h = h, d
    r = random.Random(sum(map(ord, name)))
    ph = [r.uniform(0, 6.28) for _ in range(4)]
    n, k, v, f = 12, d / 2 - .004, [], []
    for s in (1, -1):
        for j in range(n + 1):
            for i in range(n + 1):
                a, b = (math.sin(math.pi / 2 * (2 * q / n - 1)) for q in (i, j))          # closer together towards the seam
                t = max(0.0, (1 - abs(a) ** 2.4) * (1 - abs(b) ** 2.4)) ** .48
                in_a, in_b = 1 - .075 * (1 - abs(b) ** 1.5) * abs(a) ** 3, 1 - .075 * (1 - abs(a) ** 1.5) * abs(b) ** 3
                e = (abs(a) * abs(b)) ** 2 * .010 * math.sin(9 * (a - b) + ph[s])          # creases run into the corners
                v.append((a * w / 2 * in_a, s * (k * t * (1 - .10 * max(b, 0)) + .004) + e * (1 - t), h / 2 + b * h / 2 * in_b))
    m = (n + 1) ** 2
    for q in (0, 1):
        for j in range(n):
            for i in range(n):
                c = q * m + j * (n + 1) + i
                f.append((c, c + 1, c + n + 2, c + n + 1) if q else (c, c + n + 1, c + n + 2, c + 1))
    rim = [i for i in range(n)] + [j * (n + 1) + n for j in range(n)] + [n * (n + 1) + n - i for i in range(n)] + [(n - j) * (n + 1) for j in range(n)]
    f += [(rim[i], m + rim[i], m + rim[(i + 1) % len(rim)], rim[(i + 1) % len(rim)]) for i in range(len(rim))]
    if flat_:
        v = [(a, c - h / 2, d / 2 - b) for a, b, c in v]
    return solid(name, v, f, mat, smooth=True, loc=(x, y, z), rot=rot)


def pad(name, x0, x1, y0, y1, z0, z1, mat, axis="Z", r=.045, crown=.016, origin=None, rot=0.0, piping=True):
    """Seat or back cushion with a crowned face and a piped seam all round. axis = its thin direction."""
    c = ((x0 + x1) / 2, (y0 + y1) / 2, z0)
    a, b, t = {"Z": (x1 - x0, y1 - y0, z1 - z0), "Y": (x1 - x0, z1 - z0, y1 - y0), "X": (y1 - y0, z1 - z0, x1 - x0)}[axis]
    m, P = min(a, b) / 2, Parts()
    ring = lambda i, z: oblong(-a / 2 + i, a / 2 - i, -b / 2 + i, b / 2 - i, max(.012, r - i), z, 4, 2)
    up = lambda i: crown * (1 - (1 - i / m) ** 2)
    e = min(.022, t * .3)
    bead = [(.008, .0004), (.0035, .0035), (-.0020, .0045), (-.0065, .0005), (-.0050, -.0045), (-.0025, -.0085)] if piping else [(.004, -.004)]          # the cord in the seam: inwards, up
    half = [(i, -h) for i, h in bead] + [(-.003, e), (-.004, t * .5 - crown * .3)]
    face = [(m * .96, up(m * .96)), (m * .52, up(m * .52)), (.045, up(.045)), (.012, .001)]
    top, low = t - crown * .8, crown * .5
    P.rings([ring(i, low - h * .5) for i, h in face] + [ring(i, low + h) for i, h in half] + [ring(i, top - h) for i, h in half[-2::-1]] + [ring(i, top + h) for i, h in face[::-1]])
    # local z is the thickness: lay it on the right side, its middle at the origin, its foot on the ground
    M = {"Z": Matrix.Identity(4), "Y": Matrix.Translation((0, t / 2, b / 2)) @ Matrix.Rotation(math.pi / 2, 4, "X"), "X": Matrix.Translation((-t / 2, 0, b / 2)) @ Matrix.Rotation(math.pi / 2, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X")}[axis]
    if origin is None:
        return P.done(name, mat, 60, M=M, loc=c, rot=rot)
    return P.done(name, mat, 60, M=Matrix.Translation(c) @ M, loc=origin, rot=rot)


def drape(name, w, y0, y1, z, side, foot, mat, thick=.03, seed=1, fold=.014, puff=.0, step=.07, **k_):
    """Cloth lying on a box and hanging over its edges. w = width of the box, y0 = its foot end, y1 = upper edge of the cloth (nothing hangs there), z = top."""
    r, rd = .065, random.Random(seed)
    ph = [rd.uniform(0, 6.28) for _ in range(8)]
    S = np.linspace(-w / 2 - side, w / 2 + side, max(8, round((w + 2 * side) / step)) + 1)
    T = np.linspace(y0 - foot, y1, max(6, round((y1 - y0 + foot) / step)) + 1)
    v = []
    for q in T:
        for s in S:
            ex, ey = max(0.0, abs(s) - (w / 2 - r)), max(0.0, y0 + r - q) if foot else 0.0
            e = math.hypot(ex, ey)
            e1 = min(e, max(side, foot) + r)                     # the corner is cut round, so it does not trail on the floor
            out, down = (r * math.sin(e1 / r), r * (1 - math.cos(e1 / r))) if e1 < r * math.pi / 2 else (r, r + e1 - r * math.pi / 2)
            dx, dy = (math.copysign(ex, s) / e, -ey / e) if e else (0, 0)
            px, py = max(-w / 2 + r, min(w / 2 - r, s)), max(y0 + r, q) if foot else q
            hang = min(1, max(0, down - .04) / .14)
            u = q * abs(dx) + s * abs(dy) + math.atan2(abs(dy), abs(dx)) * .35
            wave = fold * hang * (math.sin(u * 21 + ph[0]) + .6 * math.sin(u * 37 + ph[1]) + 1.6)          # only outwards, away from what lies below
            lie = 1 - min(1, e / r)
            up = lie * (.0045 * math.sin(7 * s + 3 * q + ph[2]) * math.sin(5 * q - 2 * s + ph[3]) + .0035 * math.sin(17 * s - 9 * q + ph[4]))
            if puff:                                             # stitched into fields like a down duvet
                a_, b_ = (s / (w / max(2, round(w / .42)))) % 1, ((q - y1) / .42) % 1
                up += lie * puff * (min(a_, 1 - a_, b_, 1 - b_, .28) / .28) ** .5
            v.append((px + dx * (out + wave), py + dy * (out + wave), z + up - down))
    n, m = len(S), len(T)
    f = [(j * n + i, j * n + i + 1, (j + 1) * n + i + 1, (j + 1) * n + i) for j in range(m - 1) for i in range(n - 1)]
    # its thickness shows only at the hem: an edge, and a strip one step wide on the underside
    V = np.array(v)
    G = V.reshape(m, n, 3)
    N = np.cross(np.gradient(G, axis=1), np.gradient(G, axis=0)).reshape(-1, 3)
    N /= np.maximum(np.linalg.norm(N, axis=1), 1e-9)[:, None]
    loop = lambda e: [e * n + i for i in range(e, n - e)] + [j * n + n - 1 - e for j in range(e + 1, m - e)] + [(m - 1 - e) * n + i for i in range(n - 2 - e, e - 1, -1)] + [j * n + e for j in range(m - 2 - e, e, -1)]
    outer = loop(0)
    inner = [min(max(q // n, 1), m - 2) * n + min(max(q % n, 1), n - 2) for q in outer]
    k, c = len(V), len(outer)
    V = np.vstack([V, V[outer] - N[outer] * thick, V[inner] - N[inner] * thick])
    f += [(outer[(i + 1) % c], outer[i], k + i, k + (i + 1) % c) for i in range(c)]
    f += [(k + (i + 1) % c, k + i, k + c + i, k + c + (i + 1) % c) for i in range(c)]
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, p)) for p in V], [], f)
    me.validate()
    me.materials.append(mat)
    return crease(add(name, me, smooth=True, **k_), 60)


def sofa(name, x, y, z, w, rot, fabric, legs, pillows=()):
    """Sofa centred on x,y; its back is at local +y, so rot=0 faces -y."""
    d = .95
    R = lambda px, py: (x + px * math.cos(rot) - py * math.sin(rot), y + px * math.sin(rot) + py * math.cos(rot))
    org = dict(origin=(x, y, z), rot=rot)
    boxes(name + " base", [(-w / 2 + .01, w / 2 - .01, -d / 2 + .01, d / 2 - .01, .12, .30)], fabric, bevel=.03, seg=3, **org)
    P = Parts()
    for sx in (-1, 1):
        for sy in (-1, 1):
            P.turn([(0, 0), (.016, 0), (.019, .004), (.027, .13), (0, .13)], (sx * (w / 2 - .1), sy * .38, 0), seg=14)
    P.done(name + " legs", legs, loc=(x, y, z), rot=rot)
    for s in (-1, 1):
        a, b = (-w / 2, -w / 2 + .20) if s < 0 else (w / 2 - .20, w / 2)
        pad(f"{name} arm {s}", a, b, -d / 2 + .004, d / 2, .12, .61, fabric, "X", r=.085, crown=.020, **org)
    pad(name + " back", -w / 2 + .205, w / 2 - .205, d / 2 - .20, d / 2, .25, .80, fabric, "Y", r=.075, crown=.020, **org)
    n = max(2, round((w - .4) / .8))
    cw = (w - .4) / n
    for i in range(n):
        cx = -w / 2 + .2 + cw * (i + .5)
        pad(f"{name} seat {i}", cx - cw / 2 + .003, cx + cw / 2 - .003, -d / 2 + .010, .235, .29, .46, fabric, r=.05, crown=.030, **org)
        px, py = R(cx, .175)
        o = pad(f"{name} back cushion {i}", -cw / 2 + .012, cw / 2 - .012, -.09, .09, 0, .43, fabric, "Y", r=.07, crown=.045, origin=(px, py, z + .445))
        o.rotation_mode, o.rotation_euler = "XYZ", (math.radians(-9), 0, rot)
    for i, m in enumerate(pillows):
        px, py = R((-1) ** i * (w / 2 - .42 - .12 * (i // 2)), -.035)          # its corners must not poke through the back
        o = cushion(f"{name} pillow {i}", px, py, z + .462, .46, .17, .44, m)
        o.rotation_euler = (math.radians(-20), 0, rot + (.25 if i % 2 else -.25))


def bed(name, x, y, z, w, rot, wood, sheet, duvet, throw, frame=.05, head=.12, hb=1.10):
    """Bed with its headboard at local +y, centred on x with the head at y."""
    L_ = 2.08
    R = lambda px, py: (x + px * math.cos(rot) - py * math.sin(rot), y + px * math.sin(rot) + py * math.cos(rot))
    org = dict(origin=(x, y, z), rot=rot)
    boxes(name + " frame", [(-w / 2 - frame, w / 2 + frame, -L_ - .05, 0, .10, .30), (-w / 2 - head, w / 2 + head, -.07, 0, .10, hb)], wood, bevel=.015, **org)
    boxes(name + " legs", [(sx * w / 2 - .03, sx * w / 2 + .03, yy - .03, yy + .03, 0, .1) for sx in (-1, 1) for yy in (-.1, -L_ + .05)], wood, **org)
    pad(name + " mattress", -w / 2, w / 2, -L_, -.08, .30, .535, sheet, r=.07, crown=.012, **org)
    seed = sum(map(ord, name))
    at = dict(loc=(x, y, z), rot=rot)
    # the same seed for all three, so that their folds run together and none pokes through the one above
    drape(name + " duvet", w + .036, -L_ - .034, -.60, .590, .215, .215, duvet, thick=.036, seed=seed, puff=.018, fold=.011, **at)
    drape(name + " duvet fold", w + .056, -.94, -.585, .634, .150, 0, sheet, thick=.010, seed=seed, fold=.011, **at)          # the sheet turned back over its upper edge
    drape(name + " throw", w + .066, -L_ + .13, -L_ + .70, .634, .285, 0, throw, thick=.010, seed=seed, fold=.011, **at)
    n = 1 if w < 1.2 else 2
    for i in range(n):
        px, py = R((i - (n - 1) / 2) * w / 2, -.335)
        o = cushion(f"{name} pillow {i + 1}", px, py, z + .515, min(.72, w / n - .08), .48, .17, sheet, flat_=True)
        o.rotation_euler = (math.radians(13), 0, rot)


def garment(P, at, p, w, l, seed, mat=0):
    """Shirt or dress on a hanger, seen edge-on in a wardrobe. at(p, q, h) = point along the rail, across it, above the hook."""
    r = random.Random(seed)
    ph, t = r.uniform(0, 6.28), .017
    prof = [(.05, .60, .30), (.075, .95, .24), (.10, 1.30, .22), (.30, 1.15, .165), (.55, 1.25, .160), (.80, 1.4, .175), (1.0, 1.5, .190)]          # how far down, thickness, half width
    R = []
    for k, (a, th, hw) in enumerate(prof):
        hw = w * hw / .21 if k > 2 else (.045, .10, w * .93)[k]
        h = -.05 - (l * a if k > 2 else (.012, .034, .085)[k])
        c = []
        for j in range(12):
            an = 2 * math.pi * j / 12
            q = hw * math.copysign(abs(math.sin(an)) ** .8, math.sin(an))
            c.append(at(p + t * th * math.cos(an) + .006 * a * math.sin(q * 38 + ph), q, h))
        R.append(c)
    P.rings(R, mat=mat)
    sl = r.choice((.30, .58, .58))
    for s in (-1, 1):                              # sleeves hang down in front of the sides
        P.pipe([at(p, s * w * .88, -.115), at(p + .006, s * w * .99, -.20), at(p + .010, s * w * 1.0, -.10 - sl * .6), at(p + .004, s * w * .97, -.10 - sl)], [.020, .024, .021, .018], 7, round_=1, mat=mat)


def hanging(name, face, p0, p1, d, z, room, mats, metal, seed=1, width=.21):
    """Clothes rail between p0 and p1 with a few things on it; d = its place across the cupboard, z = its height, room = free height below."""
    r = random.Random(seed)
    al = face in "SN"
    P = (lambda p, q, h: (p, d + q, z + h)) if al else (lambda p, q, h: (d + q, p, z + h))
    tube(name + " rail", [P(p0, 0, 0), P(p1, 0, 0)], .012, metal)
    p, i, clothes, hooks = p0 + .10, 0, {}, Parts()
    while p < p1 - .10:
        w, l = width * r.uniform(.88, 1.0), min(r.uniform(.62, 1.05), room - .12)
        garment(clothes.setdefault(r.randrange(len(mats)), Parts()), P, p, w, l, seed * 31 + i)
        hooks.pipe([P(p, -.006, .004), P(p, .004, .0165), P(p, .015, .004), P(p, .003, -.020), P(p, 0, -.052)], .0024, 5, round_=1)
        hooks.pipe([P(p, -w * .90, -.108), P(p, -.05, -.062), P(p, 0, -.050), P(p, .05, -.062), P(p, w * .90, -.108)], .0055, 5, round_=1)
        p, i = p + r.uniform(.075, .17), i + 1
    for k, q in clothes.items():
        q.done(f"{name} clothes {k + 1}", mats[k], 70)
    hooks.done(name + " hangers", metal)


def folded(name, x0, x1, y0, y1, z, h, n, mat, face="S", seed=1):
    """Pile of n folded towels or jumpers, the round folds towards `face`; h = height of one."""
    r, P = random.Random(seed), Parts()
    al = face in "SN"
    a0, a1, d0, d1 = (x0, x1, y0, y1) if al else (y0, y1, x0, x1)
    front, back = (d0, d1) if face in "SW" else (d1, d0)
    sg = 1 if back > front else -1
    for k in range(n):
        lay, sh, b = 3 if h > .045 else 2, r.uniform(0, .010), z + k * h
        th = h / lay
        for i in range(lay):                       # each layer is a flat strip that is round at the front
            zc, rd = b + th * (i + .5), th * (.50 if i == 0 else .455)
            f_ = front + sg * (sh + (.004 if i % 2 else 0))
            sec = [(f_ + sg * (rd - rd * math.cos(q)), zc + rd * math.sin(q)) for q in (-1.35, -.8, -.27, .27, .8, 1.35)] + [(back - sg * .004, zc + rd * .97), (back, zc), (back - sg * .004, zc - rd * .97)]
            e = .006
            rows = [(a0 + sh * .5, .55), (a0 + sh * .5 + e, 1), (a0 + (a1 - a0) * .33, 1.04), (a0 + (a1 - a0) * .67, 1.02), (a1 - sh * .4 - e, 1), (a1 - sh * .4, .55)]
            P.rings([[((a, q, zc + (zz - zc) * s) if al else (q, a, zc + (zz - zc) * s)) for q, zz in sec] for a, s in rows])
    return P.done(name, mat, 60)


def cabinets(name, x0, x1, y0, y1, z0, z1, face, n, body, front, metal, rows=1, gap=.003, inside=(), hinge=None, t=.02, lid=True):
    """Cupboard with `n` doors or, if the fronts are low, drawers. Every front opens by itself. face is one of 'S','N','E','W'.

    inside = cloth materials for the clothes of a wardrobe. hinge = side for a single door. lid=False leaves the top open for a sink."""
    for fl in Ctx.floors:                                 # recessed plinth down to the floor
        if .01 < z0 - fl < .12:
            box(name + " plinth", x0 + (.05 if face == "W" else 0), x1 - (.05 if face == "E" else 0), y0 + (.05 if face == "S" else 0), y1 - (.05 if face == "N" else 0), fl, z0, metal)
    al = face in "SN"
    a0, a1, d0, d1 = (x0, x1, y0, y1) if al else (y0, y1, x0, x1)
    fr = d0 if face in "SW" else d1                       # plane of the carcass front
    depth, w, h = d1 - d0, (a1 - a0) / n, (z1 - z0) / rows
    drawers, tall = h < .45, h > 1.2
    posts = [a0 + i * w for i in (range(1, n) if drawers else range(2, n, 2))]
    top = z1 - .34                                        # hat shelf of a wardrobe
    shelves = [z0 + j * h - .009 for j in range(1, rows)] if drawers else [top] if tall else [z0 + h * .5]
    boxes(name + " carcass", hollow(x0, x1, y0, y1, z0, z1, face, shelves=shelves, posts=posts, lid=lid), body)
    if tall and inside:
        ends = [a0 + .018, *[c for p in posts for c in (p - .009, p + .009)], a1 - .018]
        for k, (p, q) in enumerate(zip(ends[::2], ends[1::2])):
            hanging(f"{name} inside {k + 1}", face, p, q, (d0 + d1) / 2, top - .07, top - .07 - z0, inside, metal, len(name) + k, min(.21, (d1 - d0) / 2 - .05))
            m, c = (p + q) / 2, (d0 + d1) / 2
            folded(f"{name} inside, folded {k + 1}", *((m - .17, m + .15, c - .13, c + .13) if al else (c - .13, c + .13, m - .17, m + .15)), top + .018, .052, 3, inside[k % len(inside)], face, k)
    for i in range(n):
        for j in range(rows):
            p0, p1, q0, q1 = a0 + i * w + gap / 2, a0 + (i + 1) * w - gap / 2, z0 + j * h + gap / 2, z0 + (j + 1) * h - gap / 2
            nm = f"{name} {'drawer' if drawers else 'door'} {i * rows + j + 1}" if n * rows > 1 else name + (" drawer" if drawers else " door")
            right = (hinge or 0) if n == 1 else 0 if i % 2 == 0 and i < n - 1 else 1          # pairs open away from each other
            mid, hz = (p0 + p1) / 2, q1 - .06
            move = pull(nm, face, depth * .78) if drawers else swing(nm, face, fr + (t if face in "NE" else -t), p0, p1, right, 86)      # the handle must not touch a wall beside it
            with move:
                boxes(nm + " front", [on_face(face, p0, p1, .001, t, q0, q1, fr)], front, bevel=.003)
                if tall:                                 # upright handle at hand height, away from the hinge
                    fl_ = max([f_ for f_ in Ctx.floors if f_ <= z0 + .01] or [z0])
                    xh = p0 + .05 if right else p1 - .05
                    boxes(nm + " handle", [on_face(face, xh - .006, xh + .006, t - .002, t + .025, fl_ + .95, fl_ + 1.17, fr)], metal)
                else:
                    boxes(nm + " handle", [on_face(face, mid - .07, mid + .07, t - .002, t + .025, hz, hz + .012, fr)], metal)
                if drawers:
                    s0, s1 = p0 + (.030 if i == 0 else .022), p1 - (.030 if i == n - 1 else .022)
                    tray(nm, face, s0, s1, fr, depth - .05, q0 + .028, q1 - .07, body)


# ---------------------------------------------------------------- rustic pieces
def live_slab(name, x0, x1, y0, y1, z, t, mat, seed=1, wob=.045, round_end=0):
    """Timber slab with natural wavy long edges. round_end = radius of the two corners at x0.

    Its origin is the middle of the given rectangle, on the underside, whatever the outline does."""
    r = random.Random(seed)
    n = max(6, int((x1 - x0) / .14))
    ph = [r.uniform(0, 6.28) for _ in range(6)]
    w = lambda u, k: wob * (.55 * math.sin(u * 3.1 + ph[k]) + .3 * math.sin(u * 7.3 + ph[k + 1]) + .15 * math.sin(u * 15 + ph[k + 2]))
    xs = [x0 + (x1 - x0) * i / n for i in range(n + 1)]
    pts = [(x, y0 + w(x, 0)) for x in xs] + [(x, y1 + w(x, 3)) for x in reversed(xs)]
    for s_, yc in ((-1, y0 + round_end), (1, y1 - round_end)) if round_end else ():
        for q in range(1, 12):
            a = math.pi / 2 * q / 12
            n_ = (-math.cos(a), s_ * math.sin(a))
            pts = clip(pts, (x0 + round_end * (1 + n_[0]), yc + round_end * n_[1]), n_)
    o = shape(name, pts, [], t, mat, (0, 0, z), (1, 0, 0), (0, 1, 0), bevel=.014, seg=3)
    want = Vector(((x0 + x1) / 2, (y0 + y1) / 2, o.location.z + min(v.co.z for v in o.data.vertices)))
    o.data.transform(Matrix.Translation(o.location - want))
    o.location = want
    return o


def clip(poly, p, n):
    """Part of a convex polygon on the side of point p that n points away from."""
    out = []
    for i in range(len(poly)):
        a, b = poly[i], poly[(i + 1) % len(poly)]
        da, db = (a[0] - p[0]) * n[0] + (a[1] - p[1]) * n[1], (b[0] - p[0]) * n[0] + (b[1] - p[1]) * n[1]
        if da <= 0:
            out.append(a)
        if da * db < 0:
            t = da / (da - db)
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def extrude_all(name, polys, mat, thick, bevel=.01):
    """One mesh from many (polygon, top z) flat stones."""
    v, f = [], []
    for poly, z in polys:
        k, n = len(v), len(poly)
        v += [(x, y, z - thick) for x, y in poly] + [(x, y, z) for x, y in poly]
        f += [tuple(range(k + n, k + 2 * n))] + [(k + i, k + (i + 1) % n, k + n + (i + 1) % n, k + n + i) for i in range(n)]
    return solid(name, v, f, mat, bevel=bevel, seg=2)


def flagstones(name, region, z, size, mat, thick=.07, gap=.028, seed=2):
    """Irregular flagstones filling a convex, counter-clockwise region."""
    r = random.Random(seed)
    xs, ys = [p[0] for p in region], [p[1] for p in region]
    nx, ny = int((max(xs) - min(xs)) / size) + 3, int((max(ys) - min(ys)) / size) + 3
    S = {(i, j): (min(xs) + (i - 1 + .5 + r.uniform(-.38, .38)) * size, min(ys) + (j - 1 + .5 + r.uniform(-.38, .38)) * size) for i in range(nx) for j in range(ny)}
    out = []
    for (i, j), c in S.items():
        p = [(c[0] - size * 2, c[1] - size * 2), (c[0] + size * 2, c[1] - size * 2), (c[0] + size * 2, c[1] + size * 2), (c[0] - size * 2, c[1] + size * 2)]
        for a in range(-2, 3):
            for b in range(-2, 3):
                o = S.get((i + a, j + b))
                if o and (a or b) and p:
                    d = (o[0] - c[0], o[1] - c[1])
                    L_ = math.hypot(*d)
                    n = (d[0] / L_, d[1] / L_)
                    p = clip(p, (c[0] + n[0] * (L_ / 2 - gap / 2), c[1] + n[1] * (L_ / 2 - gap / 2)), n)
        for k in range(len(region)):
            if p:
                a, b = region[k], region[(k + 1) % len(region)]
                e = (b[0] - a[0], b[1] - a[1])
                L_ = math.hypot(*e)
                p = clip(p, a, (e[1] / L_, -e[0] / L_))
        if len(p) > 2 and abs(sum(p[k][0] * p[(k + 1) % len(p)][1] - p[(k + 1) % len(p)][0] * p[k][1] for k in range(len(p)))) / 2 > .02:
            out.append((p, z + r.uniform(-.007, .007)))
    return extrude_all(name, out, mat, thick, .012)


def blob(x, y, r, rnd, squash=1.0, n=9):
    a0 = rnd.uniform(0, 6.28)
    return [(x + r * rnd.uniform(.78, 1.12) * math.cos(a0 + 6.2832 * i / n) * squash, y + r * rnd.uniform(.78, 1.12) * math.sin(a0 + 6.2832 * i / n)) for i in range(n)]


def boulder(model, x, y, z, size, rot=0.0, part=0, sink=.22, name="Boulder"):
    """Imported rock scaled so its longest side is `size`, bedded into the ground."""
    P = source(model, Lib.holder)
    me, m, _ = P[part % len(P)]
    k = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", k)
    k = k.reshape(-1, 3) @ np.array(m.to_3x3()).T + np.array(m.translation)
    lo, hi = k.min(0), k.max(0)
    s = size / (hi - lo).max()
    o = bpy.data.objects.new(name, me)
    Ctx.col.objects.link(o)
    o.parent = Ctx.root
    o.matrix_local = Matrix.Translation((x, y, z - (hi[2] - lo[2]) * s * sink)) @ Matrix.Rotation(rot, 4, "Z") @ Matrix.Scale(s, 4) @ Matrix.Translation((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2])) @ m
    return o


def adirondack(name, x, y, z, rot, wood, cushion_mat=None):
    """Low slatted garden chair facing local -y."""
    k = dict(origin=(x, y, z), rot=rot)
    boxes(name + " frame", [(s * .33 - .02, s * .33 + .02, -.42, -.36, 0, .52) for s in (-1, 1)] + [(s * .33 - .02, s * .33 + .02, .22, .28, 0, .50) for s in (-1, 1)]
          + [(s * .38 - .075, s * .38 + .075, -.46, .34, .52, .545) for s in (-1, 1)] + [(-.33, .33, -.41, -.385, .24, .40), (-.33, .33, .255, .325, .49, .53), (-.33, .33, .17, .225, .25, .30)], wood, bevel=.004, **k)
    c, s_ = math.cos(rot), math.sin(rot)
    at = lambda px, py, pz: (x + px * c - py * s_, y + px * s_ + py * c, z + pz)
    o = boxes(name + " seat", [(-.325, .325, i * .105, i * .105 + .09, 0, .022) for i in range(6)], wood, origin=at(0, -.42, .37), bevel=.004)
    o.rotation_euler = (math.radians(-13), 0, rot)
    o = boxes(name + " back", [(-.30 + i * .122, -.30 + i * .122 + .11, 0, .022, 0, h) for i, h in enumerate((.66, .76, .80, .76, .66))], wood, origin=at(0, .17, .25), bevel=.004)
    o.rotation_euler = (math.radians(-24), 0, rot)
    if cushion_mat:
        q = pad(name + " cushion", -.27, .27, 0, .50, 0, .09, cushion_mat, origin=at(0, -.38, .385))
        q.rotation_euler = (math.radians(-13), 0, rot)
        q = pad(name + " back cushion", -.25, .25, -.09, 0, 0, .55, cushion_mat, "Y", origin=at(0, .14, .33))
        q.rotation_euler = (math.radians(-24), 0, rot)


def arch(a0, a1, z0, spring, rise, n=14):
    """Outline of an opening with a curved head: straight to `spring`, then up by `rise` in the middle."""
    c, h = (a0 + a1) / 2, (a1 - a0) / 2
    return [(a0, z0), (a1, z0)] + [(c + h * math.cos(math.pi * i / n), spring + rise * math.sin(math.pi * i / n)) for i in range(n + 1)]


def top_at(o, x, y, z=50.0):
    """Height of an imported object's surface under a house-local point."""
    from mathutils.bvhtree import BVHTree
    b = BVHTree.FromPolygons([o.matrix_local @ v.co for v in o.data.vertices], [tuple(p.vertices) for p in o.data.polygons])
    h = b.ray_cast(Vector((x, y, z)), Vector((0, 0, -1)))
    return h[0].z if h[0] else None
