"""Turns a .blend into raw parts for the web viewer. The .blend is opened, never saved.

blender --background demo/demo.blend --python viewer/export/export_glb.py -- demo OUT_DIR [--places DIR] [--samples 256] [--no-bake]

What it does, in order:
 1. finds everything that opens (property 'open'), and takes every visible object with its modifiers applied, in metres
 2. thins out dense objects until the triangle budget is met; plants become picture cards
 3. gives every material real texture coordinates and one flat colour picture, whatever nodes it used
 4. bakes the light of all lamps, the sun and the sky: light maps for large faces, colours per vertex for the rest
 5. writes scene.glb, the pictures and report.json. make-models.mjs packs them into the final .glb

Whatever is moved by a property called 'open' becomes a part that can be opened in the browser: the property belongs to an Empty
the part hangs on, or to the part itself. models.json says under "open" what stands open at the start.

Objects in the .blend that the viewer understands:
  spawn        an Empty: start position; you look along its local +Y axis
  nocollide_*  can be walked through
  collider_*   invisible, only for collisions. If there are any, nothing else collides except the ground
"""
import collections
import hashlib
import json
import math
import os
import re
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
A = sys.argv[sys.argv.index("--") + 1:]
KEY, OUT = A[0], os.path.abspath(A[1])
SPP = int(A[A.index("--samples") + 1]) if "--samples" in A else 256
BAKE = "--no-bake" not in A
PLACES = os.path.abspath(A[A.index("--places") + 1]) if "--places" in A else os.path.join(os.path.dirname(os.path.dirname(HERE)), "demo")
ALL = json.load(open(os.path.join(PLACES, "models.json"), encoding="utf-8"))
CFG = ALL[KEY]
os.makedirs(OUT, exist_ok=True)
S = bpy.context.scene
SOURCE = bpy.data.filepath
RANGE = 6.0                                        # light is stored as sqrt(light / RANGE), so 0..6 fits into 8 bits
REPORT = {"model": KEY, "source_mb": round(os.path.getsize(SOURCE) / 1e6, 1), "notes": []}
T0 = time.time()


def say(*a):
    print(f"EXPORT {time.time() - T0:6.1f}s", *a, flush=True)


def low(s):
    return s.lower()


def has(name, words):
    n = low(name)
    return any(w in n for w in words)


# ------------------------------------------------------------------ 1. what is in the scene
# "layouts" in models.json: sets of collections of which only one is there at a time, such as the rooms as they are and as they are planned.
# Everything else is shared. They stand in the same place, so whatever looks at the surroundings has to look at one layout only.
LAYOUTS = CFG.get("layouts", [])
WAYS = range(max(1, len(LAYOUTS)))
layout_of = lambda c: next((k for k, l in enumerate(LAYOUTS) if c in l), -1)      # by the name of a collection


def layer(tree, name):
    return tree if tree.name == name else next((r for c in tree.children for r in [layer(c, name)] if r), None)


for n_ in (n for l in LAYOUTS for n in l):         # the .blend shows only one of them
    layer(bpy.context.view_layer.layer_collection, n_).exclude = False
if CFG.get("wire_sides"):                          # finely carved scrolls have far more sides and points than one can see; thinned out later they would fall to pieces
    for cu in bpy.data.curves:
        if not 0 < cu.bevel_depth < .007 or any(s.type != "POLY" for s in cu.splines) or sum(len(s.points) - 1 for s in cu.splines) * 8 * (cu.bevel_resolution + 1) <= 1200:
            continue
        cu.bevel_resolution = min(cu.bevel_resolution, max(0, CFG["wire_sides"] // 4 - 1))
        for s in list(cu.splines):
            n = len(s.points)
            if n < 9 or s.use_cyclic_u:
                continue
            q = [(tuple(p.co), p.radius) for p in s.points]
            q = q[:-1:2] + q[-1:]
            new = cu.splines.new("POLY")
            new.points.add(len(q) - 1)
            new.material_index = s.material_index
            for p, (co, r) in zip(new.points, q):
                p.co, p.radius = co, r
            cu.splines.remove(s)
bpy.context.view_layer.update()
seen_in = lambda it, k: it.layout in (-1, k)       # -1 = in every layout
tag = lambda k: f"layout{k} " if k >= 0 else ""    # the viewer finds this in the names of its meshes
if abs(S.unit_settings.scale_length - 1) > 1e-6:
    REPORT["notes"].append(f"unit scale is {S.unit_settings.scale_length}, not 1; sizes are multiplied by it")
UNIT = S.unit_settings.scale_length

# ---- what opens. A "leaf" is a set of objects that move together; a "door" is one property 'open' with all its leaves
CTRL = [o for o in bpy.data.objects if "open" in o.keys()]


def mover(o):
    """(object whose drivers move this one, object with the property 'open'), or None if it stands still."""
    while o:
        for d in o.animation_data.drivers if o.animation_data else ():
            for v in d.driver.variables:
                for t in v.targets:
                    if t.id and t.data_path == '["open"]' and "open" in t.id.keys():
                        return o, t.id
        o = o.parent
    return None


def put_doors(v):
    for o in CTRL:
        o["open"] = REST[o.name] if v is None else float(v)
        o.update_tag()
    bpy.context.view_layer.update()


REST = {o.name: float(next((v for k, v in CFG["open"].items() if o.name.startswith(k)), o["open"])) for o in CTRL}
MOVER = {o.name: m for o in bpy.data.objects for m in [mover(o)] if m}
LEAVES = list(dict.fromkeys(m[0].name for m in MOVER.values()))
LEAF = {n: LEAVES.index(m[0].name) for n, m in MOVER.items()}
LEAF_CTRL = [next(m[1].name for m in MOVER.values() if m[0].name == n) for n in LEAVES]
STEPS = 17
PATH = np.empty((len(LEAVES), STEPS, 4, 4))
for k_ in range(STEPS):
    put_doors(k_ / (STEPS - 1))
    for i_, n in enumerate(LEAVES):
        PATH[i_, k_] = np.array(bpy.data.objects[n].matrix_world)
# What rides on another door, like a blind on a balcony door, has its own way: that of the door does not count, the viewer adds it
RIDES = {}
for i_, n in enumerate(LEAVES):
    m_ = mover(bpy.data.objects[n].parent) if bpy.data.objects[n].parent else None
    if m_ and m_[1].name != LEAF_CTRL[i_]:
        RIDES[i_] = LEAVES.index(m_[0].name)
if RIDES:
    own_ = {LEAF_CTRL[i_] for i_ in RIDES}
    for k_ in range(STEPS):
        for o in CTRL:
            o["open"] = k_ / (STEPS - 1) if o.name in own_ else 0.0
            o.update_tag()
        bpy.context.view_layer.update()
        for i_ in RIDES:
            PATH[i_, k_] = np.array(bpy.data.objects[LEAVES[i_]].matrix_world)
put_doors(None)
for i_, n in enumerate(LEAVES):                    # a fixed pane beside a sliding one has a driver too, but stands still
    if np.abs(PATH[i_] - PATH[i_, 0]).max() < 1e-4:
        LEAF = {k_: v for k_, v in LEAF.items() if v != i_}
LEAF_REST = np.array([np.array(bpy.data.objects[n].matrix_world) for n in LEAVES]).reshape(-1, 4, 4)
for o in bpy.data.objects:                         # one step is enough for rounded edges on a phone
    for m in o.modifiers:
        if m.type == "BEVEL":
            if m.width < .025:                     # cushions and mattresses keep their roundness
                m.segments = 1
            if m.width < .009:                     # hairline edges only cost triangles and leave dark lines in the light maps
                m.show_viewport = m.show_render = False
bpy.context.view_layer.update()
bpy.context.evaluated_depsgraph_get().update()

SHOWN = collections.OrderedDict()


def walk(lc, hid=False):
    c = lc.collection
    hid = hid or lc.exclude or c.hide_render
    if not hid:
        for o in c.objects:
            SHOWN.setdefault(o.name, c.name)
    for ch in lc.children:
        walk(ch, hid)


walk(bpy.context.view_layer.layer_collection)
objs = [(o, SHOWN[o.name]) for o in bpy.data.objects if o.name in SHOWN and not o.hide_render and o.type in ("MESH", "CURVE", "FONT", "SURFACE")]
special = [o for o in bpy.data.objects if o.name.startswith("collider_") and o.type == "MESH"]
objs = [(o, c) for o, c in objs if c in CFG["collections"] and not o.name.startswith("collider_") and not any(o.name.startswith(x) for x in CFG["exclude"])]
say(len(objs), "objects taken")


def redraw(o, me):
    """The mesh to publish for this object. export_hook.py may put another one in its place."""
    return me


# What only one set of places needs, such as stand-ins for pictures and shapes that may not be published: export_hook.py in their folder.
# It runs here, sees all names above and may replace redraw().
HOOK = os.path.join(PLACES, "export_hook.py")
if os.path.exists(HOOK):
    exec(compile(open(HOOK, encoding="utf-8").read(), HOOK, "exec"))


# ------------------------------------------------------------------ materials: what kind, what colour
def principled(m):
    return next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if m and m.node_tree else None


def upstream(sock, seen=None):
    """All nodes that feed a socket."""
    seen = seen if seen is not None else []
    for l in sock.links:
        if l.from_node not in seen:
            seen.append(l.from_node)
            for i in l.from_node.inputs:
                upstream(i, seen)
    return seen


class Mat:
    """How a Blender material is shown on the web."""

    def __init__(self, m):
        self.m, self.name = m, m.name if m else "none"
        self.kind, self.image, self.color, self.rough, self.emit, self.mode, self.alpha = "matt", None, (.8, .8, .8), .6, None, None, 1.0
        self.wrap = "repeat"
        b = principled(m)
        if not b:
            if m:
                self.color = tuple(m.diffuse_color[:3])
            return
        v = lambda k: b.inputs[k].default_value
        self.color, self.rough = tuple(v("Base Color")[:3]), v("Roughness")
        metal, trans, alpha = v("Metallic"), v("Transmission Weight"), b.inputs["Alpha"]
        up = upstream(b.inputs["Base Color"])
        if v("Emission Strength") > 0 and max(v("Emission Color")[:3]) > 0 and not b.inputs["Emission Color"].links:
            self.kind, self.emit = "lit", tuple(min(c * v("Emission Strength"), RANGE) for c in v("Emission Color")[:3])
        elif trans > .5:
            self.kind = "frosted" if self.rough > .3 else "water" if "water" in low(self.name) else "glass"
        elif metal > .5:
            bright = max(self.color) > .15 and self.rough < .45
            self.kind = "mirror" if self.rough < .05 and "mirror" in low(self.name) else "metal" if bright else "gloss" if self.rough < .25 else "matt"
        elif alpha.links or v("Alpha") < .99:
            self.kind = "sheer" if "SEPXYZ" in {n.type for n in upstream(alpha)} or not alpha.links else "cutout"
        elif self.rough < .2 or v("Coat Weight") > .25:
            self.kind = "gloss"
        imgs = [n for n in up if n.type == "TEX_IMAGE" and n.image]
        if self.kind in ("lit", "glass", "frosted", "water"):
            return
        if imgs:
            self.mode, self.image = "image", imgs[0]
        elif up or self.kind == "sheer" and alpha.links:
            self.mode = "nodes"                    # purely procedural: the picture is made from the nodes
            self.wrap = "mirror"
        self.sheer_h = 2.7 if self.kind == "sheer" else 1.0


MATS = {}
# "lamps" in models.json: groups of lamps that the visitor switches. Their light is baked apart from the daylight, in lamps.py
LIT, EMITS = collections.defaultdict(list), {}
if CFG.get("lamps"):
    for o_ in bpy.data.objects:
        if o_.type == "LIGHT" and "lamp" in o_:
            LIT[o_["lamp"]].append(o_)
            o_.hide_render = True
    for m_ in bpy.data.materials:                  # what such a lamp makes shine is dark by day
        b_ = principled(m_) if m_.name in CFG["lamps"].get("glow", {}) else None
        if b_:
            b_.inputs["Emission Strength"].default_value = 0


def mat(m):
    k = m.name if m else None
    if k not in MATS:
        MATS[k] = Mat(m)
    return MATS[k]


def follow(node, sock, co, uv, ob):
    """Value of a vector (or float) output for many points: the few node types the models use for coordinates."""
    t = node.type
    if t == "TEX_COORD":
        if sock == "UV":
            return np.column_stack([uv, np.zeros(len(uv))])
        if sock == "Object" and node.object:
            M = np.array(node.object.matrix_world.inverted() @ ob.matrix_world)
            return co @ M[:3, :3].T + M[:3, 3]
        if sock == "Generated":
            lo, hi = co.min(0), co.max(0)
            return (co - lo) / np.maximum(hi - lo, 1e-6)
        return co
    if t == "UVMAP":
        return np.column_stack([uv, np.zeros(len(uv))])

    def inp(i):
        s = node.inputs[i]
        if s.links:
            l = s.links[0]
            return follow(l.from_node, l.from_socket.name, co, uv, ob)
        d = s.default_value
        return np.tile(np.array(d[:3] if hasattr(d, "__len__") else [d]), (len(co), 1)).astype(float)
    if t == "MAPPING":
        p, loc, sc = inp(0), np.array(node.inputs["Location"].default_value), np.array(node.inputs["Scale"].default_value)
        R = np.array(node.inputs["Rotation"].default_value.to_matrix())
        if node.vector_type == "TEXTURE":
            return ((p - loc) @ R) / sc            # inverse rotation
        return (p * sc) @ R.T + loc
    if t == "SEPXYZ":
        p = inp(0)
        return p[:, ["X", "Y", "Z"].index(sock)][:, None]
    if t == "COMBXYZ":
        return np.column_stack([inp(i)[:, 0] for i in range(3)])
    if t == "MATH":
        a, b = inp(0)[:, :1], inp(1)[:, :1]
        return {"ADD": a + b, "SUBTRACT": a - b, "MULTIPLY": a * b}.get(node.operation, a)
    REPORT["notes"].append(f"coordinates: node {t} is not followed")
    return co


def box(p, n):
    """Box projection as Cycles does it."""
    ax = np.abs(n).argmax(1)
    x, y, z = p.T
    # a roof at exactly 45 degrees fits two sides: take the upright one, so all boards of a slope run the same way
    ax = np.where((ax == 2) & (np.abs(n[:, 0]) > np.abs(n[:, 2]) * .999), 0, np.where((ax == 2) & (np.abs(n[:, 1]) > np.abs(n[:, 2]) * .999), 1, ax))
    u = np.where(ax == 0, np.where(n[:, 0] < 0, 1 - y, y), np.where(ax == 1, np.where(n[:, 1] > 0, 1 - x, x), np.where(n[:, 2] > 0, 1 - y, y)))
    return np.column_stack([u, np.where(ax == 2, x, z)])


def coords(mt, co, uv, nrm, ob):
    """Texture coordinates for triangle corners of one material."""
    if mt.mode == "image":
        i = mt.image
        l = i.inputs["Vector"].links
        p = follow(l[0].from_node, l[0].from_socket.name, co, uv, ob) if l else np.column_stack([uv, np.zeros(len(uv))])
        return box(p, nrm) if i.projection == "BOX" else p[:, :2]
    if mt.mode == "nodes":
        if mt.kind == "sheer":                     # curtains: width along the cloth, height as it is
            w = 0 if np.ptp(co[:, 0]) > np.ptp(co[:, 1]) else 1
            return np.column_stack([co[:, w], co[:, 2] / mt.sheer_h])
        return box(co, nrm)
    return np.zeros((len(co), 2))


# ------------------------------------------------------------------ 2. geometry, thinned out
class Item:
    __slots__ = ("name", "col", "ob", "V", "T", "UV", "MI", "mats", "area", "me", "src", "lm", "card", "S", "open", "leaf", "solid", "layout")


def grab(o, dg, ratio=None, split=False):
    """Triangles of an object with its modifiers: points, corner indices, uv, material index, face normal (all local)."""
    ev = o.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    return me


def arrays(me):
    me.calc_loop_triangles()
    n, t = len(me.vertices), len(me.loop_triangles)
    V = np.empty(n * 3)
    me.vertices.foreach_get("co", V)
    T, L, M = np.empty(t * 3, np.int32), np.empty(t * 3, np.int32), np.empty(t, np.int32)
    me.loop_triangles.foreach_get("vertices", T)
    me.loop_triangles.foreach_get("loops", L)
    me.loop_triangles.foreach_get("material_index", M)
    uv = np.zeros((len(me.loops), 2))
    ul = next((u for u in me.uv_layers if u.active_render), None)
    if ul:
        b = np.empty(len(me.loops) * 2)
        ul.data.foreach_get("uv", b)
        uv = b.reshape(-1, 2)
    return V.reshape(-1, 3), T.reshape(-1, 3), uv[L].reshape(-1, 3, 2), M


def area_of(V, T):
    return np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1) / 2


dg = bpy.context.evaluated_depsgraph_get()
items, before, cards, cache = [], 0, [], {}
for o, c in objs:
    twin = cache.get(o.data.name) if not o.modifiers else None      # a tree of two million triangles is read once, however many of it stand there
    me = twin[0] if twin else redraw(o, grab(o, dg))
    if not len(me.polygons):
        continue
    V, T, UV, M = twin[1] if twin else arrays(me)
    before += len(T)
    ms = [mat(x) for x in me.materials] or [mat(None)]
    it = Item()
    it.name, it.col, it.ob, it.me, it.mats, it.card, it.src, it.leaf = o.name, c, o, me, ms, False, o.data.name, LEAF.get(o.name, -1)
    it.layout = layout_of(c)
    W = np.array(o.matrix_world)
    it.V, it.T, it.UV, it.MI = V, T, UV, M
    it.area = float(area_of(V @ W[:3, :3].T, T).sum())
    if any(has(m.name, CFG["cards"]) for m in ms) and any(m.kind == "cutout" for m in ms):
        it.card = True
        cards.append(it)
        if not o.modifiers:
            cache[o.data.name] = (me, (V, T, UV, M))
    items.append(it)
REPORT["triangles_before"] = before
say("triangles before", before, "| plants as cards", len(cards))

solid = [i for i in items if not i.card]
tri, root = np.array([len(i.T) for i in solid]), np.sqrt([i.area if i.name != CFG["ground"] else 60.0 for i in solid])      # plain ground needs few triangles


def imported(it):
    """Downloaded models are scanned or sculpted and can lose most of their points; what our scripts draw has only the points it needs."""
    return any(n.type == "TEX_IMAGE" and n.image and "/models/" in n.image.filepath.replace("\\", "/") for m in it.mats if m.m and m.m.node_tree for n in m.m.node_tree.nodes)


def loose(it):
    """Of how many separate parts an object consists: forty lamps in one ceiling can be one object."""
    key, inv = np.unique(np.round(it.V, 5), axis=0, return_inverse=True)
    t, p = inv.ravel()[it.T], np.arange(len(key))
    while True:
        q, low_ = p.copy(), p[t].min(1)
        for k in range(3):
            np.minimum.at(q, t[:, k], low_)
        q = q[q]
        if (q == p).all():
            return len(np.unique(p))
        p = q


# "keep_below" in models.json: our own objects are never thinned below that many triangles. It counts for each of their parts: thinned out together,
# small ones such as lamps and sockets would be torn to shreds
least = np.array([0 if i.name == CFG["ground"] or imported(i) else CFG.get("keep_below", 0) * (loose(i) if tri[k] > CFG.get("keep_below", 0) else 1) for k, i in enumerate(solid)])
more = np.array([max([v for k, v in CFG.get("more_detail", {}).items() if k in i.name], default=1) for i in solid])          # hoops and wickerwork fall apart sooner than plain shapes
goal = lambda K: np.minimum(tri, np.maximum(40 + K * root * more, least))
lo, hi = 1.0, 1e6
for _ in range(50):                                # one density for everything that just meets the budget
    K = math.sqrt(lo * hi)
    lo, hi = (K, hi) if goal(K).sum() < CFG["triangles"] else (lo, K)
goal = goal(K)
say("budget: about %.0f triangles per metre of size" % K)
if K < CFG.get("detail_at_least", 0):               # new things share the budget with all others and would make them cruder
    sys.exit(f"Only {K:.0f} triangles per metre are left, {CFG['detail_at_least']} are wanted: raise \"triangles\" in models.json")
tmp = bpy.data.collections.new("_work")
S.collection.children.link(tmp)
# Thinning out large downloaded plants takes longer than all the rest here, and they are the same every time: what came out is kept in raw/thin
THIN = os.path.join(os.path.dirname(HERE), "raw", "thin")
os.makedirs(THIN, exist_ok=True)
kept, known = {}, 0
for i, it in enumerate(solid):
    if tri[i] < 20000 or goal[i] >= tri[i]:
        continue
    goal[i] = max(1, float(f"{goal[i]:.1e}"))          # two digits: the budget is a little different after every change
    h = hashlib.sha256(f"1 {goal[i]:.0f} {bpy.app.version_string}".encode())
    sharp = np.empty(len(it.me.edges), bool)
    it.me.edges.foreach_get("use_edge_sharp", sharp)
    for q in (it.V, it.T, it.UV, it.MI, sharp):
        h.update(np.ascontiguousarray(q).tobytes())
    kept[i] = os.path.join(THIN, h.hexdigest()[:32] + ".npz")
work = []
for i, it in enumerate(solid):
    if i in kept and os.path.exists(kept[i]):
        with np.load(kept[i]) as z:
            it.V, it.T, it.UV, it.MI = (z[k] for k in ("V", "T", "UV", "MI"))
        os.utime(kept[i])
        known += 1
        work.append(None)
        continue
    r = goal[i] / max(1, tri[i])
    w = bpy.data.objects.new("_w", it.me)
    tmp.objects.link(w)
    if r < 1:
        w.modifiers.new("d", "DECIMATE").ratio = max(r, .004)
    w.modifiers.new("e", "EDGE_SPLIT").split_angle = math.radians(38)
    work.append(w)
bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()
for i, (it, w) in enumerate(zip(solid, work)):
    if w is None:
        continue
    m2 = bpy.data.meshes.new_from_object(w.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    V, T, UV, M = arrays(m2)
    if len(T):
        it.V, it.T, it.UV, it.MI = V, T, UV, M
        if i in kept:
            np.savez(kept[i] + ".part.npz", V=V, T=T, UV=UV, MI=M)      # an export that is stopped must not leave half a file
            os.replace(kept[i] + ".part.npz", kept[i])
    bpy.data.meshes.remove(m2)
for w in work:
    if w is not None:
        bpy.data.objects.remove(w)
for f in os.scandir(THIN):
    if time.time() - f.stat().st_mtime > 14 * 86400:
        os.remove(f.path)
say("thinned to", sum(len(i.T) for i in solid), f"({known} of {len(kept)} large models as before)")


def corners(it):
    """World points, texture coordinates and material of every triangle corner."""
    P = it.V[it.T]                                 # (t, 3, 3) local
    N = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    uv = np.zeros((len(it.T), 3, 2))
    for k in np.unique(it.MI):
        m = it.mats[min(k, len(it.mats) - 1)]
        q = it.MI == k
        if m.mode:
            uv[q] = coords(m, P[q].reshape(-1, 3), it.UV[q].reshape(-1, 2), np.repeat(N[q], 3, 0), it.ob).reshape(-1, 3, 2)
    return uv


for it in solid:
    ix = np.minimum(it.MI, len(it.mats) - 1)       # materials that no face uses must not decide what a thing is made of
    used_ = np.unique(ix)
    it.mats, it.MI = [it.mats[k] for k in used_], np.searchsorted(used_, ix)
    it.S = corners(it)
    W = np.array(it.ob.matrix_world) * 1.0
    it.V = (it.V @ W[:3, :3].T + W[:3, 3]) * UNIT
    if np.linalg.det(W[:3, :3]) < 0:
        it.T, it.S = it.T[:, ::-1], it.S[:, ::-1]
    big = it.area / max(1, len(it.T)) > .004 and it.area > .5
    it.lm = bool(big and it.leaf < 0 and not has(it.name, CFG.get("by_points", [])) and all(m.kind in ("matt", "gloss") for m in it.mats)) or it.name == CFG["ground"]


def disagree(key, tt):
    """Which triangles have to be turned so that neighbours agree (Blender's own method)."""
    bm = bmesh.new()
    ids, iv = np.unique(tt.ravel(), return_inverse=True)
    vs = [bm.verts.new(key[i]) for i in ids]
    made = []
    for k, (a, b, c) in enumerate(iv.reshape(-1, 3)):
        if a != b and b != c and a != c:
            try:
                made.append((k, bm.faces.new((vs[a], vs[b], vs[c]))))
            except ValueError:                     # the same triangle twice
                pass
    bm.normal_update()
    was = np.array([f.normal[:] for _, f in made]).reshape(-1, 3)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    now = np.array([f.normal[:] for _, f in made]).reshape(-1, 3)
    bm.free()
    return np.array([k for k, _ in made], int)[np.einsum("ij,ij->i", was, now) < 0]


def parts_of(V, T):
    """Which triangles hang together: one number per triangle."""
    inv = np.unique(np.round(V, 5), axis=0, return_inverse=True)[1].ravel()
    t = inv[T]
    p = np.arange(inv.max() + 1)
    while True:
        lo_, q = p[t].min(1), p.copy()
        for k in range(3):
            np.minimum.at(q, t[:, k], lo_)
        q = q[q]
        if (q == p).all():
            return np.unique(p[t[:, 0]], return_inverse=True)[1].ravel()
        p = q


def finer(it, longest):
    """Splits long triangles of small things: their light is measured at the corners only."""
    # bars, strips and frames are narrow: light changes only along them, larger steps will do. A part is as wide as its second longest side
    c = parts_of(it.V, it.T)
    pt, pc, n = it.V[it.T].reshape(-1, 3), np.repeat(c, 3), c.max() + 1
    many = np.bincount(pc, minlength=n)[:, None]
    mid = np.stack([np.bincount(pc, pt[:, k], n) for k in range(3)], 1) / many
    q = pt - mid[pc]
    axes = np.linalg.eigh(np.stack([np.bincount(pc, q[:, i] * q[:, j], n) for i in range(3) for j in range(3)], 1).reshape(-1, 3, 3))[1]
    q = np.einsum("ni,nij->nj", q, axes[pc])
    lo_, hi_ = np.full((n, 3), np.inf), np.full((n, 3), -np.inf)
    np.minimum.at(lo_, pc, q)
    np.maximum.at(hi_, pc, q)
    size = np.sort(hi_ - lo_, 1)[c]                # but one point in the middle at least: the ends often stick in something else and are dark
    longest = np.where(size[:, 1] < .11, np.clip(size[:, 2] / 2.9, longest, longest * 2.2), longest)
    for _ in range(16):
        P = it.V[it.T]
        L = np.stack([np.linalg.norm(P[:, (k + 1) % 3] - P[:, k], axis=1) for k in range(3)], 1)
        k = L.argmax(1)
        q = np.flatnonzero(L[np.arange(len(k)), k] > longest)          # every part has one limit, so edges shared by two triangles are split alike
        if not len(q):
            return
        r = np.arange(len(q))
        a, b, c = (it.T[q, (k[q] + i) % 3] for i in range(3))
        ua, ub, uc = (it.S[q, (k[q] + i) % 3] for i in range(3))
        m = len(it.V) + r
        it.V = np.concatenate([it.V, (it.V[a] + it.V[b]) / 2])
        it.open = np.concatenate([it.open, it.open[a] | it.open[b]])
        um = (ua + ub) / 2
        it.T[q], it.S[q] = np.stack([a, m, c], 1), np.stack([ua, um, uc], 1)
        it.T, it.S = np.concatenate([it.T, np.stack([m, b, c], 1)]), np.concatenate([it.S, np.stack([um, ub, uc], 1)])
        it.MI, longest = np.concatenate([it.MI, it.MI[q]]), np.concatenate([longest, longest[q]])


def outwards(lst, only=None):
    """Turns every part so that its faces look out of the material; Blender draws both sides, a light map has only one."""
    from mathutils.bvhtree import BVHTree
    V, T, n = [], [], 0
    for it in lst:
        V.append(it.V)
        T.append(it.T + n)
        n += len(it.V)
    tree = BVHTree.FromPolygons(np.concatenate(V).tolist(), np.concatenate(T).tolist())
    turned = 0
    for it in lst if only is None else only:
        if it.name == CFG["ground"]:
            continue
        key, inv = np.unique(np.round(it.V, 5), axis=0, return_inverse=True)
        inv = inv.ravel()
        t = inv[it.T]
        it.open = np.zeros(len(it.V), bool)
        p = np.arange(len(key))
        while True:
            lo_ = p[t].min(1)
            q = p.copy()
            for k in range(3):
                np.minimum.at(q, t[:, k], lo_)
            q = q[q]
            if (q == p).all():
                break
            p = q
        comp = p[t[:, 0]]
        order = np.argsort(comp, kind="stable")
        for g in np.split(order, np.flatnonzero(np.diff(comp[order])) + 1):
            tt = t[g]
            P = key[tt]
            # do neighbours agree? Then every edge is used as often in one direction as in the other
            de = np.concatenate([tt[:, [0, 1]], tt[:, [1, 2]], tt[:, [2, 0]]])
            one, two = (np.sort(de[:, a_].astype(np.int64) * len(key) + de[:, b_]) for a_, b_ in ((0, 1), (1, 0)))
            if (one != two).any():
                back = disagree(key, tt)
                if len(back):
                    it.T[g[back]] = it.T[g[back]][:, ::-1]
                    it.S[g[back]] = it.S[g[back]][:, ::-1]
                    tt[back] = tt[back][:, ::-1]
                    P = key[tt]
            N = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
            e = np.sort(np.concatenate([tt[:, [0, 1]], tt[:, [1, 2]], tt[:, [2, 0]]]), 1)
            closed = (np.unique(e, axis=0, return_counts=True)[1] % 2 == 0).all()
            if not closed:
                it.open[np.isin(inv, np.unique(tt))] = True
            if closed:
                c = P.reshape(-1, 3).mean(0)
                flip = np.einsum("ij,ij->i", P[:, 0] - c, N).sum() < 0
            else:                                  # an open sheet: the side with more room in front of it is the one you see
                a = np.linalg.norm(N, axis=1)
                s = np.argsort(-a)[:10]
                score = 0.0
                for i in s:
                    if a[i] < 1e-9:
                        continue
                    m, d = Vector(P[i].mean(0)), Vector(N[i] / a[i])
                    f, b = (tree.ray_cast(m + d * k * .002, d * k, 8)[3] or 8 for k in (1, -1))
                    score += (f - b) * a[i]
                flip = score < 0
            if flip:
                it.T[g] = it.T[g][:, ::-1]
                it.S[g] = it.S[g][:, ::-1]
                turned += 1
    say("parts turned the right way round:", turned)


for it in solid:
    it.T, it.S = np.ascontiguousarray(it.T).copy(), np.ascontiguousarray(it.S).copy()
for k_ in WAYS:
    outwards([i for i in solid if seen_in(i, k_)], [i for i in solid if i.layout == k_ or i.layout < 0 and k_ == 0])      # before the extra points: they leave joints in which neighbours no longer share an edge
for it in solid:
    it.solid = it.V, it.T.copy()                   # what you bump into: without the extra points, or a pane with an opening would count as a full one
    if not it.lm and any(m.kind != "lit" or max(m.color) > .01 for m in it.mats):      # what only shines needs no light on it: a glowing ridge on the horizon would become millions of points
        finer(it, .28 if it.leaf < 0 else .20)     # doors are large and plain: every step in the light shows
say("with extra points for the light:", sum(len(i.T) for i in solid))
sys.path.insert(0, HERE)
from stitch import stitch, weld  # noqa: E402
say("joints between large pieces closed with", stitch([i for i in solid if i.lm and i.name != CFG["ground"]]), "more triangles")
heavy = collections.Counter()
for it in solid:
    heavy[re.sub(r"[ _.]*\d+(?=\D|$).*", "", it.name)] += len(it.T)
REPORT["heaviest"] = dict(heavy.most_common(40))
exec(compile(open(os.path.join(HERE, "stage2.py"), encoding="utf-8").read(), os.path.join(HERE, "stage2.py"), "exec"))
