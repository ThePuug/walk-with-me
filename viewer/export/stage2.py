# Second half of export_glb.py: pictures, light and the files. It shares the names of the first half.
from concurrent.futures import ThreadPoolExecutor

import bmesh  # noqa: used by stage3
from mathutils.bvhtree import BVHTree

REPORT["baked_procedural"] = []


# ------------------------------------------------------------------ rendering small pictures: material tiles and plant cards
def gpu(sc):
    p = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
        try:
            p.compute_device_type = kind
            p.get_devices()
            if any(d.type == kind for d in p.devices):
                for d in p.devices:
                    d.use = d.type == kind
                sc.cycles.device = "GPU"
                return kind
        except TypeError:
            pass
    return "CPU"


STUDIO = bpy.data.scenes.new("_studio")
STUDIO.render.engine = "CYCLES"
S.render.engine = "CYCLES"
say("rendering on", gpu(STUDIO), gpu(S))
STUDIO.cycles.samples, STUDIO.cycles.use_denoising, STUDIO.cycles.max_bounces = 16, False, 0
STUDIO.cycles.transparent_max_bounces = 64
STUDIO.render.film_transparent = True
STUDIO.view_settings.view_transform, STUDIO.view_settings.look = "Standard", "None"
STUDIO.view_settings.exposure, STUDIO.view_settings.gamma = 0, 1
STUDIO.render.image_settings.file_format, STUDIO.render.image_settings.color_mode = "PNG", "RGBA"
STUDIO.world = bpy.data.worlds.new("_black")
CAM = bpy.data.objects.new("_cam", bpy.data.cameras.new("_cam"))
CAM.data.type = "ORTHO"
STUDIO.collection.objects.link(CAM)
STUDIO.camera = CAM


def glow(m, flat_uv):
    """Copy of a material that shows its plain base colour, with its own transparency. flat_uv: pictures use the plane's uv."""
    c = m.copy()
    nt, b = c.node_tree, principled(c)
    L = nt.links.new
    if flat_uv:
        u = nt.nodes.new("ShaderNodeUVMap")
        for n in upstream(b.inputs["Base Color"]) + upstream(b.inputs["Alpha"]):
            if n.type == "TEX_IMAGE":
                n.projection = "FLAT"
                L(u.outputs[0], n.inputs["Vector"])
            elif n.type in ("VERTEX_COLOR", "ATTRIBUTE"):      # a second colour kept in the mesh; the plane has none, so count it as white
                for o_ in n.outputs:
                    for l in list(o_.links):
                        if hasattr(l.to_socket.default_value, "__len__"):
                            l.to_socket.default_value = (1,) * len(l.to_socket.default_value)
                        else:
                            l.to_socket.default_value = 1
                        nt.links.remove(l)
    e, tr, mx = nt.nodes.new("ShaderNodeEmission"), nt.nodes.new("ShaderNodeBsdfTransparent"), nt.nodes.new("ShaderNodeMixShader")
    for s, d in ((b.inputs["Base Color"], e.inputs[0]), (b.inputs["Alpha"], mx.inputs[0])):
        if s.links:
            L(s.links[0].from_socket, d)
        else:
            d.default_value = s.default_value
    L(tr.outputs[0], mx.inputs[1])
    L(e.outputs[0], mx.inputs[2])
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    for l in list(out.inputs["Displacement"].links):
        nt.links.remove(l)
    L(mx.outputs[0], out.inputs[0])
    return c


import lightstore  # noqa: E402

STORE = os.path.join(os.path.dirname(HERE), "raw", "light")
with open(os.path.join(HERE, "stage2.py"), "rb") as f_:      # a change in this file makes all light new, one in its first half all pictures as well
    text_ = f_.read()
METHOD, PICTURES = hashlib.sha256(text_).hexdigest(), hashlib.sha256(text_.split(b"- 4. " + b"light")[0]).hexdigest()


def shoot(path, w, h):
    STUDIO.render.resolution_x, STUDIO.render.resolution_y, STUDIO.render.resolution_percentage = w, h, 100
    STUDIO.render.filepath = path
    lightstore.keep_file(STORE, lightstore.picture_key(STUDIO, PICTURES, w, h), path, lambda: bpy.ops.render.render(write_still=True, scene=STUDIO.name))


def pixels(path):
    im = bpy.data.images.load(path)
    a = np.empty(len(im.pixels), np.float32)
    im.pixels.foreach_get(a)
    a = a.reshape(im.size[1], im.size[0], 4)       # first row is the bottom one
    bpy.data.images.remove(im)
    return a


def store(path, a, data=False):
    im = bpy.data.images.new("_o", a.shape[1], a.shape[0], alpha=True)
    im.colorspace_settings.name = "Non-Color" if data else "sRGB"
    im.pixels.foreach_set(np.ascontiguousarray(a, np.float32).ravel())
    im.filepath_raw, im.file_format = path, "PNG"
    im.save()
    bpy.data.images.remove(im)


def fill_edges(a, steps=24):
    """Spreads the colour of leaves into the empty space around them, so no dark rims appear."""
    rgb_, k = a[..., :3] * (a[..., 3:] > .3), (a[..., 3] > .3).astype(np.float32)
    for _ in range(steps):
        s, w = rgb_.copy(), k.copy()
        for ax, d in ((0, 1), (0, -1), (1, 1), (1, -1)):
            s += np.roll(rgb_, d, ax)
            w += np.roll(k, d, ax)
        new = (k == 0) & (w > 0)
        rgb_[new] = s[new] / w[new][:, None]
        k[new] = 1
    a[..., :3] = np.where((k > 0)[..., None], rgb_, a[a[..., 3] > .3][:, :3].mean(0) if (a[..., 3] > .3).any() else 0)
    return a


# ------------------------------------------------------------------ 3a. one picture per material
used, dens = collections.Counter(), collections.defaultdict(list)
for it in solid:
    P = it.V[it.T]
    ar = np.linalg.norm(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), axis=1) / 2
    d1, d2 = it.S[:, 1] - it.S[:, 0], it.S[:, 2] - it.S[:, 0]
    au = np.abs(d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]) / 2
    for k in np.unique(it.MI):
        m, q = it.mats[min(k, len(it.mats) - 1)], it.MI == k
        used[m.name] += float(ar[q].sum())
        ok = q & (ar > 1e-7) & (au > 1e-12)
        if ok.any():
            dens[m.name].append((math.sqrt(au[ok].sum() / ar[ok].sum()), float(ar[ok].sum())))
plane = bpy.data.meshes.new("_plane")
plane.from_pydata([(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)], [], [(0, 1, 2, 3)])
plane.uv_layers.new(name="UVMap").data.foreach_set("uv", [0, 0, 1, 0, 1, 1, 0, 1])
PL = bpy.data.objects.new("_plane", plane)
STUDIO.collection.objects.link(PL)
TILES = {}
for nm, ar in sorted(used.items()):
    m = MATS.get(nm) or next(x for x in MATS.values() if x.name == nm)
    if not m.mode:
        continue
    d = np.average([x[0] for x in dens[nm]], weights=[x[1] for x in dens[nm]]) if dens[nm] else 1
    want = (420 if ar > 3 else 300 if ar > .4 else 200) / max(d, 1e-3)
    res = int(2 ** np.clip(round(math.log2(want)), 7, 11))
    if m.image:
        res = min(res, max(128, int(2 ** math.floor(math.log2(max(m.image.image.size))))))
    if m.kind == "cutout":
        res = max(res, 256)
    if m.mode == "nodes":
        REPORT["baked_procedural"].append(nm)
        res = min(res, 1024)
    zh = m.sheer_h if m.mode == "nodes" else 1
    plane.vertices[2].co.z = plane.vertices[3].co.z = zh
    plane.update()
    plane.materials.clear()
    plane.materials.append(glow(m.m, m.mode == "image"))
    CAM.location, CAM.rotation_euler = (.5, -2, zh / 2), (math.pi / 2, 0, 0)
    CAM.data.clip_start, CAM.data.clip_end = .1, 10
    CAM.data.ortho_scale = 1
    w, h = res, res
    if zh != 1:
        CAM.data.sensor_fit, CAM.data.ortho_scale = "HORIZONTAL", 1
        h = int(round(res * zh))
    f = os.path.join(OUT, f"tile_{len(TILES):03d}.png")
    shoot(f, w, h)
    a = pixels(f)
    if zh != 1:                                    # back to a power of two
        r = np.linspace(0, len(a) - 1, res).astype(int)
        a = a[r]
        store(f, a)
    op = a[..., 3] > .5 if m.kind == "cutout" else a[..., 3] > -1
    c = a[op][:, :3].mean(0) if op.any() else np.array([.5, .5, .5])
    if c.max() < .004:
        REPORT["notes"].append(f"the picture of {nm} is black: a node of this material is not understood")
    m.color = tuple(((c + .055) / 1.055) ** 2.4)
    if m.kind == "cutout":
        store(f, fill_edges(a))
    TILES[nm] = dict(file=os.path.basename(f), size=res, wrap=m.wrap, kind=m.kind, area=round(ar, 2))
    m.tile = f
say(len(TILES), "material pictures")
STUDIO.collection.objects.unlink(PL)

# ------------------------------------------------------------------ 3b. plants as picture cards
CARD = {}
uniq = collections.OrderedDict()
for it in cards:
    uniq.setdefault(it.src, it)
count = [(1, 1) if not any(k in low(m.name) for k in CFG["slices"] for m in it.mats) else (max(CFG["slices"].values()), 2) for it in uniq.values()]
HILL = {}                                          # trees for the hills: one picture each, of the light tree models in the .blend
hill_src = [o for o in bpy.data.objects if o.type == "MESH" and any(c.name == CFG.get("hill_trees") for c in o.users_collection)]
hill_src = list({" ".join(m.name for m in o.data.materials if m) + str(len(o.data.vertices)): o for o in hill_src}.values())[:4]
count += [(0, 2)] * len(hill_src)
px = 256                                           # as large as fits into one 2048 x 2048 picture
while px > 64 and sum((2 * n + 1) * (px * k) ** 2 for n, k in count) * 1.12 > 2048 ** 2:
    px -= 8
tiles_ = []
for src, it in uniq.items():
    ns = max([v for k, v in CFG["slices"].items() if any(k in low(m.name) for m in it.mats)] or [1])
    t = px * (2 if ns > 1 else 1)
    o = bpy.data.objects.new("_card", it.me.copy())
    gl = {m.name: glow(m.m, False) for m in it.mats}
    for i, m in enumerate(it.mats):                # one by one: clearing the list would also forget which face uses which
        if i < len(o.data.materials):
            o.data.materials[i] = gl[m.name]
    STUDIO.collection.objects.link(o)
    lo_, hi_ = it.V.min(0), it.V.max(0)
    mid, dim = (lo_ + hi_) / 2, hi_ - lo_
    out = []
    far = float(dim.max()) * 2 + 1
    CAM.data.sensor_fit = "AUTO"
    for ax in (0, 1, 2):                           # seen along x, along y, from above
        a1, a2 = ((1, 2), (0, 2), (0, 1))[ax]
        n = 1 if ax == 2 else ns
        sc_ = float(max(dim[a1], dim[a2])) * 1.03 + 1e-4
        for k in range(n):
            s0 = lo_[ax] + dim[ax] * k / n
            s1 = lo_[ax] + dim[ax] * (k + 1) / n
            c = mid.copy()
            if ax == 0:
                c[0] = s1 + far
                rot = (math.pi / 2, 0, math.pi / 2)
            elif ax == 1:
                c[1] = s0 - far
                rot = (math.pi / 2, 0, 0)
            else:
                c[2] = s1 + far
                rot = (0, 0, 0)
            CAM.location, CAM.rotation_euler = c, rot
            CAM.data.ortho_scale, CAM.data.clip_start, CAM.data.clip_end = sc_, far - 1e-3, far + (s1 - s0) + 1e-3
            f = os.path.join(OUT, "_c.png")
            shoot(f, t, t)
            img = fill_edges(pixels(f))
            u, v = dim[a1] / sc_ / 2, dim[a2] / sc_ / 2
            at = (s0 + s1) / 2 if ax < 2 else lo_[2] + dim[2] * .6
            q = []
            for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = mid.copy()
                p[a1] += x * dim[a1] / 2
                p[a2] += y * dim[a2] / 2
                p[ax] = at
                q.append((p, .5 + x * u, .5 + y * v))
            out.append(q)
            tiles_.append((t, img, q, src))
    CARD[src] = out
    me_ = o.data
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(me_)
for h_ in hill_src:
    o = bpy.data.objects.new("_card", h_.data.copy())
    for i, m in enumerate(list(o.data.materials)):
        o.data.materials[i] = glow(m, False)
    STUDIO.collection.objects.link(o)
    v_ = np.empty(len(o.data.vertices) * 3)
    o.data.vertices.foreach_get("co", v_)
    lo_, hi_ = v_.reshape(-1, 3).min(0), v_.reshape(-1, 3).max(0)
    mid, dim, t = (lo_ + hi_) / 2, hi_ - lo_, px * 2
    sc_ = float(max(dim[0], dim[2])) * 1.03
    CAM.location, CAM.rotation_euler = (mid[0], lo_[1] - 5, mid[2]), (math.pi / 2, 0, 0)
    CAM.data.ortho_scale, CAM.data.clip_start, CAM.data.clip_end = sc_, .01, 30
    f = os.path.join(OUT, "_c.png")
    shoot(f, t, t)
    img, w_, h2 = fill_edges(pixels(f)), dim[0] / sc_ / 2, dim[2] / sc_ / 2
    q = [(np.array((x * dim[0] / 2, 0, (y + 1) * dim[2] / 2)) / dim[2], .5 + x * w_, .5 + y * h2) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]          # one metre high
    tiles_.append((t, img, q, "hill"))
    HILL[h_.name] = q
    me_ = o.data
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(me_)
if tiles_:                                         # shelf packing into one picture
    tiles_.sort(key=lambda q: -q[0])
    W = 2048 if sum(t[0] ** 2 for t in tiles_) > 1024 * 1024 * .9 else 1024
    x = y = row = 0
    where = []
    for t, img, q, src in tiles_:
        if x + t > W:
            x, y, row = 0, y + row, 0
        where.append((x, y))
        x, row = x + t, max(row, t)
    Hh = int(2 ** math.ceil(math.log2(y + row)))
    if Hh > 2048:
        REPORT["notes"].append(f"the plant picture is {Hh} px high, more than 2048")
    atlas = np.zeros((Hh, W, 4), np.float32)
    for (x, y), (t, img, q, src) in zip(where, tiles_):
        atlas[y:y + t, x:x + t] = img
        for i, (p, u, v) in enumerate(q):
            q[i] = (p, (x + u * t) / W, (y + v * t) / Hh)
    store(os.path.join(OUT, "plants.png"), atlas)
    REPORT["plants"] = dict(kinds=len(uniq), placed=len(cards), picture=[W, Hh], triangles_before=int(sum(len(i.T) for i in cards)))
    say("plants:", len(uniq), "kinds,", len(cards), "placed, picture", W, Hh)

# ------------------------------------------------------------------ the sky of the scene, as one picture all the way round
old_world, STUDIO.world = STUDIO.world, S.world
STUDIO.render.film_transparent = False
STUDIO.cycles.samples = 4
pano = bpy.data.cameras.new("_pano")
pano.type, pano.panorama_type = "PANO", "EQUIRECTANGULAR"
PC = bpy.data.objects.new("_pano", pano)
PC.rotation_euler = (math.pi / 2, 0, -math.pi / 2)     # the middle of the picture is +X, as three.js expects
STUDIO.collection.objects.link(PC)
STUDIO.camera = PC
STUDIO.view_settings.view_transform = "Raw"
STUDIO.view_settings.exposure = 0
STUDIO.render.image_settings.file_format, STUDIO.render.image_settings.color_mode = "OPEN_EXR", "RGB"
f = os.path.join(OUT, "_sky.exr")
shoot(f, 2048, 1024)
im = bpy.data.images.load(f)
a = np.empty(len(im.pixels), np.float32)
im.pixels.foreach_get(a)
a = a.reshape(1024, 2048, -1)[..., :3]
SKY = 2.0                                          # brightest value that is kept
x = np.clip(a / SKY, 0, 1)
store(os.path.join(OUT, "sky.png"), np.dstack([np.where(x <= .0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - .055), np.ones((1024, 2048))]), True)
say("sky, mean", round(float(a.mean()), 3))


# ------------------------------------------------------------------ 4. light
def simple(m, uvname="UVMap", lm=None):
    """Plain stand-in used while baking: right colour, no shine."""
    n = bpy.data.materials.new("B_" + m.name)
    n.use_nodes = True
    nt, b = n.node_tree, principled(n)
    b.inputs["Roughness"].default_value, b.inputs["Specular IOR Level"].default_value = 1, 0
    c = [min(.85, max(.02, v)) for v in m.color]
    b.inputs["Base Color"].default_value = (*c, 1)
    t = None
    if getattr(m, "tile", None):
        t, u = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeUVMap")
        u.uv_map = uvname
        t.image = bpy.data.images.load(m.tile, check_existing=True)
        t.extension = "MIRROR" if m.wrap == "mirror" else "REPEAT"
        nt.links.new(u.outputs[0], t.inputs[0])
        nt.links.new(t.outputs[0], b.inputs["Base Color"])
    out = next(x for x in nt.nodes if x.type == "OUTPUT_MATERIAL")
    if m.kind == "lit":
        b.inputs["Emission Color"].default_value = (*m.emit, 1)
        b.inputs["Emission Strength"].default_value = 1
    if m.kind in ("cutout", "sheer") and t:
        if m.kind == "cutout":
            nt.links.new(t.outputs[1], b.inputs["Alpha"])
        else:                                      # cloth lets half of the light through
            tr, mx = nt.nodes.new("ShaderNodeBsdfTransparent"), nt.nodes.new("ShaderNodeMixShader")
            mx.inputs[0].default_value = .55
            nt.links.new(tr.outputs[0], mx.inputs[1])
            nt.links.new(b.outputs[0], mx.inputs[2])
            nt.links.new(mx.outputs[0], out.inputs[0])
    if lm:
        i = nt.nodes.new("ShaderNodeTexImage")
        i.image = lm
        nt.nodes.active = i
        i.select = True
    return n


def solid_mesh(name, V, T, UV, MI, mats_):
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(V))
    me.vertices.foreach_set("co", np.asarray(V, np.float32).ravel())
    me.loops.add(len(T) * 3)
    me.loops.foreach_set("vertex_index", np.asarray(T, np.int32).ravel())
    me.polygons.add(len(T))
    me.polygons.foreach_set("loop_start", np.arange(0, len(T) * 3, 3, np.int32))
    me.polygons.foreach_set("material_index", np.asarray(MI, np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(T), bool))
    me.uv_layers.new(name="UVMap").data.foreach_set("uv", np.asarray(UV, np.float32).ravel())
    for m in mats_:
        me.materials.append(m)
    me.update(calc_edges=True)
    o = bpy.data.objects.new(name, me)
    S.collection.objects.link(o)
    return o


def join(lst):
    """Several items -> one set of arrays with a shared material list."""
    V, T, U, M, names, n = [], [], [], [], [], 0
    for it in lst:
        ix = np.array([names.index(m.name) if m.name in names else (names.append(m.name), len(names) - 1)[1] for m in it.mats])
        V.append(it.V)
        T.append(it.T + n)
        U.append(it.S)
        M.append(ix[np.minimum(it.MI, len(ix) - 1)])
        n += len(it.V)
    return np.concatenate(V), np.concatenate(T), np.concatenate(U), np.concatenate(M), names


def thin_edges(V, T, uv, size, least=3.4):
    """Gives thin faces, like the edge of a table top, a strip of their own in the light map that is a few pixels wide.

    In their true width they would be narrower than a pixel and could only borrow the light of a neighbour that looks another way.
    uv is changed in place, before packing. Returns which triangles have light of their own there: these strips, and slivers that
    are part of a wide face."""
    P = V[T]
    e = P[:, [1, 2, 0]] - P
    ln = np.linalg.norm(e, axis=2)
    n = np.cross(e[:, 0], e[:, 1])
    big = np.linalg.norm(n, axis=1)
    n /= np.maximum(big, 1e-12)[:, None]
    long_ = ln.argmax(1)
    d = e[np.arange(len(T)), long_] / np.maximum(ln.max(1), 1e-9)[:, None]
    ar = big.sum() / 2
    grain = math.sqrt(.6 * size * size / ar)       # pixels per metre, about what the packing will reach
    s = math.sqrt(np.abs(np.cross(uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0])).sum() / 2 / ar)      # map units per metre
    thin = (big / np.maximum(ln.max(1), 1e-9) * grain < 2.2) | (big < 1e-9)
    pos = np.unique(np.round(V, 4), axis=0, return_inverse=True)[1].ravel()[T]
    edges = collections.defaultdict(list)
    for i in range(len(T)):
        for k in range(3):
            a, b, ua, ub = pos[i, k], pos[i, (k + 1) % 3], uv[i, k].copy(), uv[i, (k + 1) % 3].copy()
            if a != b:
                edges[(a, b) if a < b else (b, a)].append((i, ua, ub) if a < b else (i, ub, ua))
    # what lies side by side in the map and bends gently or not at all is one surface. Is it wide enough to have light of its own there?
    # Its triangles may be thin all the same: slivers, the fan of a round table top, the facets of its rim
    flat, group = collections.defaultdict(list), np.arange(len(T))

    def top(i):
        while group[i] != i:
            group[i] = group[group[i]]
            i = group[i]
        return i
    joined = []
    for lst in edges.values():
        for i, a, b in lst:
            for j, c, f in lst:
                if j == i:
                    continue
                if n[i] @ n[j] > .999:             # in the same plane
                    flat[i].append(j)
                if i < j and n[i] @ n[j] > .97 and np.abs(a - c).max() + np.abs(b - f).max() < .02 * s / grain:
                    group[top(i)] = top(j)
                    joined.append((i, j, np.linalg.norm(P[i][:, None] - P[j][None], axis=2)))
    group = np.array([top(i) for i in range(len(T))])
    rim = np.bincount(group, ln.sum(1), len(T))    # length of its outline: all sides, less those that two of its triangles share
    for i, j, d_ in joined:
        a, b = np.unravel_index(np.argsort(d_, axis=None)[:2], (3, 3))[0]
        rim[group[i]] -= 2 * np.linalg.norm(P[i][a] - P[i][b])
    width = np.bincount(group, big, len(T)) / np.maximum(rim, 1e-9)      # twice the area by the outline
    own = ~thin | (width[group] * grain > 2)
    seen, y, strips, metres = own.copy(), uv[..., 1].max() + 10 * s / grain, 0, 0.0
    x0 = uv[..., 0].min()
    for i in np.flatnonzero(~own):
        if seen[i]:
            continue
        seen[i], part, stack = True, [i], [i]
        while stack:
            for j in flat[stack.pop()]:
                if not seen[j] and abs(d[i] @ d[j]) > .985:
                    seen[j] = True
                    part.append(j)
                    stack.append(j)
        q = P[part]
        k = max(part, key=lambda j: ln[j].max())
        a, b = q @ d[k], q @ np.cross(n[k], d[k])
        if big[k] < 1e-9 or np.ptp(a) < .04 or np.ptp(b) < 2e-4:
            continue                               # tiny ones take the light of their neighbours, see borrow() in stage3.py
        w = max(np.ptp(b) * s, least * s / grain)
        l_ = max(np.ptp(a) * s * .7, least * s / grain)      # along the edge a little coarser: it costs room
        uv[part] = np.stack([x0 + (a - a.min()) / np.ptp(a) * l_, y + (b - b.min()) / np.ptp(b) * w], -1)
        own[part] = True
        y, strips, metres = y + w + 4 * s / grain, strips + 1, metres + np.ptp(a)
    say(f"    {strips} thin edges, {metres:.0f} m in all, have a strip of their own; {int((~own).sum())} of {int(thin.sum())} thin triangles take the light of others")
    return own


by = {m.name: m for m in MATS.values()}
groups, left = [], [i for i in solid if i.lm and i.name != CFG["ground"]]
for k in range(len(LAYOUTS)):                      # what belongs to one layout has a light map of its own
    mine = [i for i in left if i.layout == k]
    if mine:
        groups.append((f"layout{k}", CFG["layout_map"][k], mine, False, k))
left = [i for i in left if i.layout < 0]
for g in CFG["lightmaps"]:
    mine = [i for i in left if g["collections"] == ["*"] or i.col in g["collections"]]
    left = [i for i in left if i not in mine]
    if mine:
        groups.append((g["name"], g["size"], mine, False, -1))
gr = [i for i in solid if i.name == CFG["ground"]]
if gr:
    groups.append(("ground", 2048, gr, True, -1))
TWICE = {g["name"] for g in CFG["lightmaps"] if g.get("every_layout") and LAYOUTS}      # shared walls and floors: their light is baked once for each layout
opaque = ("matt", "gloss", "metal", "mirror", "lit", "cutout", "sheer")
vc = [i for i in solid if not i.lm and all(m.kind in opaque for m in i.mats)]
clear = [i for i in solid if not i.lm and i not in vc]
half = [i for i in clear if any(m.kind in opaque for m in i.mats)]      # frames with panes: split them
for it in half:
    k = np.array([m.kind in opaque for m in it.mats])[np.minimum(it.MI, len(it.mats) - 1)]
    b = Item()
    b.name, b.col, b.ob, b.mats, b.V, b.area, b.lm, b.leaf, b.layout = it.name, it.col, it.ob, it.mats, it.V, it.area, False, it.leaf, it.layout
    b.T, b.S, b.MI, b.open = it.T[k], it.S[k], it.MI[k], it.open
    vc.append(b)
    it.T, it.S, it.MI = it.T[~k], it.S[~k], it.MI[~k]
vc, moving = [i for i in vc if i.leaf < 0], [i for i in vc if i.leaf >= 0]
say("light maps:", [(g[0], len(g[2]), sum(len(i.T) for i in g[2])) for g in groups], "| per vertex:", len(vc), sum(len(i.T) for i in vc), "| clear:", len(clear), "| on doors:", len(moving), sum(len(i.T) for i in moving))

keep = {i.ob.name for i in cards}
for o in bpy.data.objects:
    if o.type != "LIGHT" and o.name not in keep:
        o.hide_render = True
for v in CFG.get("light_off", []):
    for o in bpy.data.objects:
        if o.type == "LIGHT" and o.name.startswith(v):
            o.hide_render = True
bpy.context.window.scene = S
ONE = {g["name"] for g in CFG["lightmaps"] if g.get("one_surface")}      # walls and ceilings, often built from several pieces
FLAT = os.path.join(os.path.dirname(HERE), "raw", "flat")
os.makedirs(FLAT, exist_ok=True)
for f_ in os.scandir(FLAT):
    if time.time() - f_.stat().st_mtime > 14 * 86400:
        os.remove(f_.path)
OWN, LMO, HOME = {}, [], {}                        # HOME: which layout an object to be baked belongs to
for name, size, lst, planar, home in groups:
    V, T, U, M, names = join(lst)
    if not planar:
        V, T, U, M, inner = weld(V, T, U, M, name in ONE)
        say(f"  {name}: {inner} hidden triangles dropped" + (", what lies in one plane is one surface" if name in ONE else ""))
    im = bpy.data.images.new("LM_" + name, size, size, alpha=False, float_buffer=True)
    im.colorspace_settings.name = "Non-Color"
    o = solid_mesh("LM_" + name, V, T, U, M, [simple(by[n], lm=im) for n in names])
    l2 = o.data.uv_layers.new(name="LM")
    o.data.uv_layers.active = l2
    if planar:
        lo_, hi_ = V.min(0)[:2], V.max(0)[:2]
        l2.data.foreach_set("uv", (((V[T.ravel()][:, :2] - lo_) / (hi_ - lo_)) * .998 + .001).astype(np.float32).ravel())
    else:
        h = hashlib.sha256(f"{METHOD} {size} {bpy.app.version_string}".encode())      # laying a house out flat takes minutes: what has not changed comes from raw/flat
        for x_ in (V, T):
            h.update(np.ascontiguousarray(np.round(x_, 6)).tobytes())
        flat_ = os.path.join(FLAT, h.hexdigest()[:32] + ".npz")
        if os.path.exists(flat_):
            with np.load(flat_) as z_:
                u, OWN[name] = z_["u"], z_["own"]
            os.utime(flat_)
            o.data.uv_layers["LM"].data.foreach_set("uv", u)
            q = u.reshape(-1, 3, 2)
        else:
            bpy.ops.object.select_all(action="DESELECT")
            o.select_set(True)
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0, area_weight=0, correct_aspect=False, scale_to_bounds=False)
            bpy.ops.uv.select_all(action="SELECT")
            bpy.ops.uv.average_islands_scale()
            bpy.ops.object.mode_set(mode="OBJECT")
            u = np.empty(len(T) * 6, np.float32)
            o.data.uv_layers["LM"].data.foreach_get("uv", u)
            q = u.reshape(-1, 3, 2).astype(float)
            OWN[name] = thin_edges(V, T, q, size)
            o.data.uv_layers["LM"].data.foreach_set("uv", q.astype(np.float32).ravel())
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.select_all(action="SELECT")
            bpy.ops.uv.pack_islands(rotate=True, rotate_method="AXIS_ALIGNED", margin_method="FRACTION", margin=1.6 / size, shape_method="CONCAVE")
            bpy.ops.object.mode_set(mode="OBJECT")
            u = np.empty(len(T) * 6, np.float32)
            o.data.uv_layers["LM"].data.foreach_get("uv", u)     # l2 is no longer valid after edit mode
            q = u.reshape(-1, 3, 2)
            np.savez(flat_ + ".part.npz", u=u, own=OWN[name])
            os.replace(flat_ + ".part.npz", flat_)
        P = V[T]
        ar = np.linalg.norm(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), axis=1).sum() / 2
        au = np.abs(np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])).sum() / 2
        say(f"  {name}: {ar:.0f} m2, {au:.0%} of the map used, {math.sqrt(au / ar) * size:.0f} pixels per metre")
    o.data.uv_layers["UVMap"].active_render = True
    LMO.append((name, size, o, im, names))
    HOME[o.name] = home
VCS = []                                           # small things: the shared ones, then those of every layout
for home in range(-1, len(LAYOUTS)):
    mine = [i for i in vc if i.layout == home]
    if mine:
        a = join(mine)
        o = solid_mesh("VC" + tag(home), *a[:4], [simple(by[n]) for n in a[4]])
        o.data.color_attributes.new("light", "FLOAT_COLOR", "POINT")
        HOME[o.name] = home
        VCS.append(dict(o=o, a=a, home=home, open=np.concatenate([i.open for i in mine])))
# What moves: baked by itself, in several positions. It is left out while the rest is baked: cupboards would be black inside, and
# an open door would leave its shadow on the wall behind it. Only what keeps the daylight out stays, see "bake_shut" in models.json.
# Of furniture that unfolds ("stays") only the part with the property is there: the wall behind the back of a sofa bed is seen when it is flat
STAYS = [any(c.startswith(k) for k in CFG.get("stays", [])) for c in LEAF_CTRL]
AWAY = [not any(c.startswith(k) for k in CFG["bake_shut"]) or s_ and n_ != c for n_, c, s_ in zip(LEAVES, LEAF_CTRL, STAYS)]
DO = []
for part in ([i for i in moving if AWAY[i.leaf] == w_ and i.layout == h_] for h_ in range(-1, len(LAYOUTS)) for w_ in (False, True)):
    if part:
        a = join(part)
        o = solid_mesh("DOORS", *a[:4], [simple(by[n]) for n in a[4]])
        o.data.color_attributes.new("light", "FLOAT_COLOR", "POINT")
        DO.append((o, a, np.concatenate([np.full(len(i.V), i.leaf) for i in part]), AWAY[part[0].leaf]))
        HOME[o.name] = part[0].layout
if cards:                                          # one small upward triangle above each plant measures its light
    pv, pt = [], []
    for i, it in enumerate(cards):
        W = np.array(it.ob.matrix_world)
        w = it.V @ W[:3, :3].T + W[:3, 3]
        c, r = (w.min(0) + w.max(0)) / 2, .03
        c[2] = w[:, 2].max() + .02
        pv += [c + (r, 0, 0), c + (-r, r, 0), c + (-r, -r, 0)]
        pt.append((3 * i, 3 * i + 1, 3 * i + 2))
    PO = solid_mesh("PLANTS", np.array(pv) * UNIT, np.array(pt), np.zeros((len(pt), 3, 2)), np.zeros(len(pt)), [simple(mat(None))])
    PO.data.color_attributes.new("light", "FLOAT_COLOR", "POINT")

S.cycles.samples, S.cycles.use_adaptive_sampling, S.cycles.use_denoising = SPP, False, False
S.cycles.max_bounces, S.cycles.diffuse_bounces, S.cycles.transparent_max_bounces = 6, 6, 24
S.cycles.sample_clamp_indirect = 6
S.cycles.caustics_reflective = S.cycles.caustics_refractive = False


LAMPS = {o.name: layout_of(c.name) for o in bpy.data.objects if o.type == "LIGHT" and not o.hide_render for c in o.users_collection if layout_of(c.name) >= 0}
NOW = dict(doors=False, layout=0)


def show(**what):
    """Which doors and which layout are there while the light is baked."""
    NOW.update(what)
    for n, h in HOME.items():
        bpy.data.objects[n].hide_render = h not in (-1, NOW["layout"])
    for n, h in LAMPS.items():
        bpy.data.objects[n].hide_render = h != NOW["layout"]
    for o, *_, away in DO:
        o.hide_render = o.hide_render or away and not NOW["doors"]


show()


def bake(o, target):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    if BAKE:
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, target=target, margin=6, margin_type="EXTEND", use_clear=True)


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= .0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - .055)


def denoised(a):
    """Blender's denoiser (OpenImageDenoise) for a finished light map: it keeps shadow edges and takes the grain away."""
    n = len(a)
    im = bpy.data.images.new("_noisy", n, n, alpha=False, float_buffer=True)
    im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(np.dstack([a, np.ones((n, n), np.float32)]).astype(np.float32).ravel())
    im.filepath_raw, im.file_format = os.path.join(OUT, "_noisy.exr"), "OPEN_EXR"
    im.save()
    im.source = "FILE"
    sc = bpy.data.scenes.new("_denoise")
    sc.render.engine, sc.view_settings.view_transform = "BLENDER_WORKBENCH", "Raw"
    sc.render.resolution_x = sc.render.resolution_y = n
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format, sc.render.image_settings.color_depth, sc.render.filepath = "OPEN_EXR", "32", os.path.join(OUT, "_clean.exr")
    cam = bpy.data.objects.new("_dn", bpy.data.cameras.new("_dn"))      # nothing is rendered, but Blender insists on one
    sc.collection.objects.link(cam)
    sc.camera = cam
    ng = bpy.data.node_groups.new("_denoise", "CompositorNodeTree")
    ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    sc.compositing_node_group = ng
    i, d, o = (ng.nodes.new(k) for k in ("CompositorNodeImage", "CompositorNodeDenoise", "NodeGroupOutput"))
    i.image = im
    ng.links.new(i.outputs[0], d.inputs["Image"])
    ng.links.new(d.outputs[0], o.inputs[0])
    bpy.ops.render.render(scene=sc.name, write_still=True)
    out = pixels(sc.render.filepath)[..., :3]
    bpy.data.scenes.remove(sc)
    bpy.data.images.remove(im)
    off, moved = abs(float(out.mean()) / max(1e-6, float(a.mean())) - 1), float(np.abs(out - a).mean()) / max(1e-6, float(a.mean()))
    if out.shape != a.shape or not np.isfinite(out).all() or off > .1 or moved > .6:
        sys.exit(f"Denoising a light map went wrong: brightness changed by {off:.0%}, pixels by {moved:.0%}")
    return np.maximum(out, 0)


def rows(f, n, pad, parts=24):
    """The same for bands of rows, on all cores: f(rows of a band, with `pad` more on both sides) gives the band."""
    e = np.linspace(0, n, parts + 1).astype(int)
    with ThreadPoolExecutor(max(2, (os.cpu_count() or 4) - 2)) as ex:
        return np.concatenate(list(ex.map(lambda q: f(np.arange(q[0] - pad, q[1] + pad) % n), zip(e, e[1:]))))


def quieter(a):
    """Removes single hot or cold pixels that are left, without softening shadow edges."""
    def part(r):
        b = a[r]
        med = np.median(np.stack([np.roll(b, (i, j), (0, 1)) for i in (-1, 0, 1) for j in (-1, 0, 1)]), 0)
        d = np.abs(b - med).max(-1, keepdims=True)
        return np.where(d > .25 * (med.max(-1, keepdims=True) + .02), med, .5 * b + .5 * med)[1:-1]
    return rows(part, len(a), 1)


def islands(o, size):
    """Which surface every pixel of a light map belongs to: once only the pixels on it, once with the empty border around it. -1 = none."""
    m = len(o.data.polygons)
    u = np.empty(m * 6, np.float32)
    o.data.uv_layers["LM"].data.foreach_get("uv", u)
    u = u.reshape(-1, 3, 2).astype(float) * size
    t = np.unique(np.round(u.reshape(-1, 2), 2), axis=0, return_inverse=True)[1].ravel().reshape(-1, 3)
    p = np.arange(t.max() + 1)
    while True:                                    # what hangs together gets one number
        lo_, q = p[t].min(1), p.copy()
        for k in range(3):
            np.minimum.at(q, t[:, k], lo_)
        q = q[q]
        if (q == p).all():
            break
        p = q
    one = np.unique(p[t[:, 0]], return_inverse=True)[1].ravel()
    core = np.full((size, size), -1, np.int32)
    for (a, b, c), i in zip(u, one):
        x0, y0 = np.floor(np.minimum(np.minimum(a, b), c)).astype(int).clip(0, size - 1)
        x1, y1 = np.ceil(np.maximum(np.maximum(a, b), c)).astype(int).clip(1, size)
        d = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(d) < 1e-9 or x1 <= x0 or y1 <= y0:
            continue
        X, Y_ = np.arange(x0, x1) + .5, (np.arange(y0, y1) + .5)[:, None]
        e = [((r[0] - q[0]) * (Y_ - q[1]) - (r[1] - q[1]) * (X - q[0])) / d for q, r in ((a, b), (b, c), (c, a))]
        core[y0:y1, x0:x1][(e[0] >= -1e-6) & (e[1] >= -1e-6) & (e[2] >= -1e-6)] = i
    wide = core.copy()
    for _ in range(8):
        for s in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            r = np.roll(wide, s, (0, 1))
            wide = np.where(wide < 0, r, wide)
    return core, wide


_solid = {}


def solids(layout):
    """Everything with a light map of its own in this layout, to be asked quickly for what lies in front of a point."""
    if layout not in _solid:
        vs, fs, n = [], [], 0
        for _, _, ob, *_ in LMO:
            if HOME[ob.name] in (-1, layout):
                v, t, m_ = np.empty(len(ob.data.vertices) * 3), np.empty(len(ob.data.polygons) * 3, np.int32), np.array(ob.matrix_world)
                ob.data.vertices.foreach_get("co", v)
                ob.data.loops.foreach_get("vertex_index", t)
                vs.append(v.reshape(-1, 3) @ m_[:3, :3].T + m_[:3, 3])
                fs.append(t.reshape(-1, 3) + n)
                n += len(vs[-1])
        _solid[layout] = BVHTree.FromPolygons(np.concatenate(vs).tolist(), np.concatenate(fs).tolist(), all_triangles=True)
    return _solid[layout]


def unseen(a, core, o, size):
    """Points of a light map that nobody can ever see: under a wall, behind a cupboard. They are dark but for a trace of stray light, and that would
    leave dark dots all along the edge where the wall stands. Only dark points are looked at, and a ray decides: does something lie right on this
    point, or is it inside a solid? A real shadow stays as it is."""
    l = a @ np.array([.2126, .7152, .0722], np.float32)
    s, w = np.zeros_like(l), np.zeros_like(l)
    for i in range(-1, 2):                         # a little smoother first, or the grain of the light would make half of all points look dark
        for j in range(-1, 2):
            k = np.roll(core, (i, j), (0, 1)) == core
            s += np.where(k, np.roll(l, (i, j), (0, 1)), 0)
            w += k
    s = np.where(core >= 0, s / np.maximum(w, 1), 0)
    near = s.copy()
    for r in (2, 5, 9, 14):
        for i, j in ((0, 1), (1, 0), (0, -1), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            q = (i * r, j * r)
            near = np.maximum(near, np.where(np.roll(core, q, (0, 1)) == core, np.roll(s, q, (0, 1)), 0))
    maybe = (core >= 0) & (l > 1e-7) & (np.minimum(s, 2 * l) < .3 * near)
    me, out, n = o.data, np.zeros(core.shape, bool), 0
    v = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", v)
    m_ = np.array(o.matrix_world)
    v = v.reshape(-1, 3) @ m_[:3, :3].T + m_[:3, 3]
    t, u = np.empty(len(me.polygons) * 3, np.int32), np.empty(len(me.polygons) * 6, np.float32)
    me.loops.foreach_get("vertex_index", t)
    me.uv_layers["LM"].data.foreach_get("uv", u)
    cast = solids(NOW["layout"]).ray_cast
    for tri, (p, q, r) in zip(t.reshape(-1, 3), u.reshape(-1, 3, 2).astype(float) * size):
        x0, y0 = np.floor(np.minimum(np.minimum(p, q), r)).astype(int).clip(0, size - 1)
        x1, y1 = np.ceil(np.maximum(np.maximum(p, q), r)).astype(int).clip(1, size)
        d = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
        if abs(d) < 1e-9 or x1 <= x0 or y1 <= y0 or not maybe[y0:y1, x0:x1].any():
            continue
        yy, xx = np.nonzero(maybe[y0:y1, x0:x1])
        X, Y_ = xx + x0 + .5, yy + y0 + .5
        b = ((X - p[0]) * (r[1] - p[1]) - (Y_ - p[1]) * (r[0] - p[0])) / d
        c = ((q[0] - p[0]) * (Y_ - p[1]) - (q[1] - p[1]) * (X - p[0])) / d
        k = (b >= -1e-6) & (c >= -1e-6) & (b + c <= 1 + 1e-6)
        if not k.any():
            continue
        A, B, C_ = v[tri]
        no = np.cross(B - A, C_ - A)
        ln = np.linalg.norm(no)
        if ln < 1e-12:
            continue
        no = Vector(no / ln)
        P = A + b[k, None] * (B - A) + c[k, None] * (C_ - A)
        for w, i, j in zip(P, yy[k] + y0, xx[k] + x0):
            hit, hn, _, far = cast(Vector(w) + no * (.0004 * UNIT), no, 12 * UNIT)
            n += 1
            if hit is not None and (hn.dot(no) > .05 or far < .008 * UNIT):
                out[i, j] = True
    say(f"    {int(out.sum())} of {n} dark points lie under something and take the light of their surroundings")
    return out


def lend(a, core, blind):
    """Points without light of their own take that of the nearest points on the same surface, ring by ring. What lies beside them in the map by chance
    has no say in it."""
    n, want = len(core), np.flatnonzero((core >= 0) & (blind | (a.sum(-1) <= 1e-7)))
    f, c, has_ = a.reshape(-1, 3), core.ravel(), ((core >= 0) & ~blind & (a.sum(-1) > 1e-7)).ravel()
    f[want] = 0
    for _ in range(60):
        if not len(want):
            break
        s, w = np.zeros((len(want), 3), np.float32), np.zeros(len(want), np.float32)
        for d in (1, -1, n, -n, n + 1, n - 1, 1 - n, -1 - n):
            q = (want + d) % (n * n)
            k = has_[q] & (c[q] == c[want])
            s[k] += f[q[k]]
            w += k
        k = w > 0
        if not k.any():
            break
        f[want[k]] = s[k] / w[k, None]
        has_[want[k]] = True
        want = want[~k]
    return a


def apart(a, core, wide):
    """Takes the grain out of a light map without mixing surfaces that only happen to lie side by side in it: neighbours are
    cleaned in different passes, and in each pass the space of all others is filled with the light of the surfaces themselves."""
    m, pairs = core.max() + 1, []
    for r in (3, 7, 12, 18, 26):
        for s in ((0, r), (r, 0), (r, r), (r, -r)):
            q = np.roll(wide, s, (0, 1))
            k = (wide >= 0) & (q >= 0) & (wide != q)
            pairs.append(np.unique(wide[k].astype(np.int64) * m + q[k]))
    pairs = np.unique(np.concatenate(pairs))
    near = collections.defaultdict(set)
    for x in pairs:
        near[int(x // m)].add(int(x % m))
        near[int(x % m)].add(int(x // m))
    turn = np.full(m, -1)
    for i in sorted(range(m), key=lambda i: -len(near[i])):
        used = collections.Counter(turn[j] for j in near[i] if turn[j] >= 0)
        turn[i] = min(range(7), key=lambda c: (used[c], c))
    out = fill_gaps(a)
    for c in range(turn.max() + 1):
        mine = np.where(core >= 0, turn[core], -1) == c
        if a[mine].any():                          # not where all is black
            b = denoised(fill_gaps(np.where(mine[..., None], a, 0)))
            out = np.where((np.where(wide >= 0, turn[wide], -1) == c)[..., None], b, out)
    return out


def calm(a, reach=2, k=.16, wide=None):
    """Evens out the rest of the grain but keeps shadow edges: neighbours count only if they are about equally bright."""
    for _ in range(2):
        l = np.log(a @ np.array([.2126, .7152, .0722], np.float32) + 4e-3)

        def part(r, a=a, l=l):
            A, L, G, mid = a[r], l[r], None if wide is None else wide[r], slice(reach, len(r) - reach)
            s, w = np.zeros_like(A[mid]), np.zeros(L[mid].shape, np.float32)
            for i in range(-reach, reach + 1):
                y = slice(reach - i, len(r) - reach - i)
                for j in range(-reach, reach + 1):
                    q = np.exp(-((np.roll(L[y], j, 1) - L[mid]) / k) ** 2 - (i * i + j * j) / 5)
                    if G is not None:
                        q = q * (np.roll(G[y], j, 1) == G[mid])
                    s += np.roll(A[y], j, 1) * q[..., None]
                    w += q
            return s / w[..., None]
        a = rows(part, len(a), reach)
    return a


def fill_gaps(a):
    """Empty space between the islands takes the light of its neighbours, so no dark seams show up from afar."""
    k = (a.sum(-1) > 1e-7).astype(np.float32)
    levels = [(a * k[..., None], k)]
    while len(levels[-1][1]) % 2 == 0:             # down to one point, or to 3 x 3 for a map of 1536
        c, w = levels[-1]
        n = len(w) // 2
        w2 = w.reshape(n, 2, n, 2).sum((1, 3))
        c2 = c.reshape(n, 2, n, 2, 3).sum((1, 3)) / np.maximum(w2, 1e-6)[..., None]
        levels.append((c2 * (w2 > 0)[..., None], (w2 > 0).astype(np.float32)))
    c, w = levels[-1]
    up = np.where(w[..., None] > 0, c, c.sum((0, 1)) / max(1, w.sum()))
    for c, w in reversed(levels[:-1]):
        up = np.where(w[..., None] > 0, c, up.repeat(2, 0).repeat(2, 1))
    return up


GRIDS = [collections.defaultdict(lambda: [0.0, 0.0]) for _ in WAYS]
Y = np.array([.2126, .7152, .0722])


def measure(P, light, home=-1):
    """Light on a face, collected in boxes of 1 x 1 x 1.3 m: the viewer sets its exposure from them."""
    ar = np.linalg.norm(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), axis=1) / 2
    c = np.floor(P.mean(1) / (1, 1, 1.3)).astype(int)
    for k, a_, l in zip(map(tuple, c), ar, light @ Y):
        if a_ > 1e-5 and l > .006:                 # not the insides of cupboards
            for j in WAYS if home < 0 else (home,):
                GRIDS[j][k][0] += a_ * math.sqrt(l)
                GRIDS[j][k][1] += a_


LMAX, LIGHT = {}, {}                                  # LIGHT: the finished maps, to look up how bright a face is
for (name, size, o, im, names), again in [(g, k) for g in LMO for k in (WAYS if g[0] in TWICE else (HOME[g[2].name],))]:
    show(layout=max(0, again))

    def lit():
        a = np.empty(size * size * 4, np.float32)
        for wait in (0, 20):                       # when the memory of the graphics card is full, because something else needs it, Blender bakes black without a word
            time.sleep(wait)
            bake(o, "IMAGE_TEXTURES")
            im.pixels.foreach_get(a)
            if a.reshape(-1, 4)[:, :3].max() > 1e-6:
                break
            say(f"  light map {name} came out black")
        else:
            sys.exit(f"The light map {name} came out black twice. Is the memory of the graphics card full? Close other programs that use it.")
        a = a.reshape(size, size, 4)[..., :3]
        core, wide = islands(o, size)              # the denoiser gives up where many small pieces lie side by side, calm() does the rest
        if os.environ.get("LIGHT_RAW"):            # to look into stains: the light as it was calculated, before anything is smoothed
            os.makedirs(os.environ["LIGHT_RAW"], exist_ok=True)
            np.savez(os.path.join(os.environ["LIGHT_RAW"], f"{name}@{again}.npz"), a=a.astype(np.float16), core=core.astype(np.int16), wide=wide.astype(np.int16))
        lend(a, core, unseen(a, core, o, size))
        l = calm(quieter(apart(a, core, wide)), wide=wide)
        return l.astype(np.float32), np.packbits(a.sum(-1) > 1e-7)
    if BAKE:
        l, used = lightstore.keep(STORE, lightstore.key(S, o, METHOD, "map", size), lit)
        used = np.unpackbits(used).reshape(size, size).astype(bool)
    else:
        l, used = np.ones((size, size, 3), np.float32), np.ones((size, size), bool)
    n = len(o.data.polygons)
    v = np.empty(len(o.data.vertices) * 3, np.float32)
    o.data.vertices.foreach_get("co", v)
    t = np.empty(n * 3, np.int32)
    o.data.loops.foreach_get("vertex_index", t)
    u = np.empty(n * 6, np.float32)
    o.data.uv_layers["LM"].data.foreach_get("uv", u)
    c = (u.reshape(-1, 3, 2).mean(1) * size).astype(int).clip(0, size - 1)
    measure(v.reshape(-1, 3)[t.reshape(-1, 3)], l[c[:, 1], c[:, 0]], again)
    LIGHT.setdefault(name, l @ Y)
    name += f"@{again}" if name in TWICE and again else ""
    # 8 bits for 0..6 leave a dim room only some 35 steps, which shows as blotches: every map gets a range of its own.
    # Only the brightest spots right beside a lamp are cut off
    LMAX[name] = float(np.clip(np.percentile(l[used], 99.7) * 1.25, .8, RANGE)) if BAKE else RANGE
    # A dim wall has some 60 steps of brightness, and their edges would show as contour lines: a fixed pattern of 4 x 4 points below one step hides them.
    # Furniture has a grain of its own and does without: the pattern costs some bytes
    fine_ = (name.split("@")[0] in ONE) * np.tile((np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) + .5) / 16 - .5, (size // 4, size // 4))[..., None] / 255
    store(os.path.join(OUT, f"light_{name}.png"), np.dstack([np.clip(srgb(l / LMAX[name]) + fine_, 0, 1), np.ones((size, size))]), True)
    say("  light map", name, "done, mean", round(float((l @ Y).mean()), 3), "range", round(LMAX[name], 2))


def soften(L, T, where):
    """Where two cushions of a sofa bed meet they are black in every position, and that would show as a line of tar: such points get half
    the light of their brightest neighbour. Folds and seams, which are only a little darker, stay as they are."""
    for _ in range(10):
        near = np.zeros_like(L)
        for i, j in ((0, 1), (1, 2), (2, 0), (1, 0), (2, 1), (0, 2)):
            np.maximum.at(near, T[:, i], L[T[:, j]])
        k = where & (L.sum(1) < .35 * near.sum(1))
        if not k.any():
            break
        L[k] = .5 * near[k]
    E_ = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)
    many = np.maximum(np.bincount(E_.ravel(), minlength=len(L)), 1)[:, None]
    for _ in range(3):                             # the points lie so close together here that the grain of the light would show
        s = np.zeros_like(L)
        for i, j in ((0, 1), (1, 0)):
            np.add.at(s, E_[:, i], L[E_[:, j]])
        L[where] = (.5 * L + .5 * s / many)[where]


def vertex_light(o):
    def lit():
        bake(o, "VERTEX_COLORS")
        a = np.empty(len(o.data.vertices) * 4, np.float32)
        o.data.color_attributes["light"].data.foreach_get("color", a)
        return (a.reshape(-1, 4)[:, :3],)
    return lightstore.keep(STORE, lightstore.key(S, o, METHOD, "points"), lit)[0] if BAKE else np.ones((len(o.data.vertices), 3))


S.cycles.samples = min(SPP, 512)
for c in VCS:
    show(layout=max(0, c["home"]))
    c["VL"] = vertex_light(c["o"])
# light on doors: the best of several positions, so that no side is black once it is turned to the room.
# The sun counts only where a door stands at the start, else its patch would travel along.
BOTH = np.array(STAYS, bool)
SUNS = [o for o in bpy.data.objects if o.type == "LIGHT" and o.data.type == "SUN" and not o.hide_render]
DL = []
if DO:
    show(doors=True)
    S.cycles.samples = min(SPP * 2, max(SPP, 512))      # the best of several is also the noisiest of several; beyond that more rays are not seen on such small things
    best = [np.zeros((len(d[2]), 3)) for d in DO]
    for pose in (None, 0, 8, 16):
        for (o, a, lf, *_), b in zip(DO, best):
            v = a[0]
            if pose is not None:
                M_ = np.einsum("nij,njk->nik", PATH[:, pose], np.linalg.inv(LEAF_REST))[lf]
                v = np.einsum("nij,nj->ni", M_[:, :3, :3], v / UNIT) + M_[:, :3, 3]
                v = v * UNIT
            o.data.vertices.foreach_set("co", v.astype(np.float32).ravel())
            o.data.update()
        for s_ in SUNS:
            s_.hide_render = pose is not None
        for k, (o, *_, away) in enumerate(DO):
            both = BOTH[DO[k][2]]                  # what stays shut while the rest is baked is mostly seen shut, except for these
            if pose and not away and not both.any():
                continue
            show(layout=max(0, HOME[o.name]))
            best[k] = np.where(both[:, None] | (away or not pose), np.maximum(best[k], vertex_light(o)), best[k])
    for s_ in SUNS:
        s_.hide_render = False
    for (o, a, lf, *_), b in zip(DO, best):
        soften(b, a[1], BOTH[lf])
        for i in np.unique(lf):                    # here all doors stand open at once and shade each other: the back of one would come out black.
            if AWAY[i] and not BOTH[i]:              # Each leaf gets at least 30 % of what its well lit points get
                q = lf == i
                m = b[q].mean(1)
                b[q] = np.maximum(b[q], .3 * b[q][m >= np.percentile(m, 75)].mean(0))
        o.data.vertices.foreach_set("co", a[0].astype(np.float32).ravel())
        o.data.update()
        DL.append(b)
    show(doors=False)
    S.cycles.samples = SPP
    say("  light on doors done")
for c in VCS:
    if c["open"].any():                            # cloth and other thin sheets are seen from both sides: take the lighter one
        V, T, U, M, names = c["a"]
        VB = solid_mesh("VC_back", V, T[:, ::-1], U[:, ::-1], M, [simple(by[n]) for n in names])
        VB.data.color_attributes.new("light", "FLOAT_COLOR", "POINT")
        show(layout=max(0, c["home"]))
        c["o"].hide_render = True
        c["VL"] = np.where(c["open"][:, None], np.maximum(c["VL"], vertex_light(VB)), c["VL"])
        VB.hide_render = True
show(layout=0)                                     # the plants are measured next, in the shade of everything else


def uncover(VL, V, T, home=-1):
    """Points under something else, such as a panel behind slats, are black and would leave stains: they take the light of their neighbours."""
    N = np.zeros_like(V)
    n = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    for k in range(3):
        np.add.at(N, T[:, k], n)
    N /= np.maximum(np.linalg.norm(N, axis=1), 1e-12)[:, None]
    # inside something solid? Then rays leave it through the back of its faces. One ray can miss that at a joint, so five are asked
    side = np.cross(N, np.where(np.abs(N[:, 2:]) > .9, (1.0, 0, 0), (0, 0, 1.0)))
    side /= np.maximum(np.linalg.norm(side, axis=1), 1e-12)[:, None]
    up, votes = np.cross(N, side), np.zeros(len(V), int)
    for a, b in ((0, 0), (1.5, .2), (-1.5, .3), (.2, 1.5), (.3, -1.5)):
        D = N + side * a + up * b
        D /= np.maximum(np.linalg.norm(D, axis=1), 1e-12)[:, None]
        for i, (p, d) in enumerate(zip((V + N * .003).tolist(), D.tolist())):
            h = EVERYTHING[max(0, home)].ray_cast(p, d, 6)
            votes[i] += h[0] is not None and h[1][0] * d[0] + h[1][1] * d[1] + h[1][2] * d[2] > .02
    hid = votes >= 2
    E_ = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)
    VL, known, was = VL.copy(), ~hid, int(hid.sum())
    for _ in range(12):
        s_, w_ = np.zeros_like(VL), np.zeros(len(VL))
        for a, b in ((0, 1), (1, 0)):
            q = known[E_[:, b]] & ~known[E_[:, a]]
            np.add.at(s_, E_[q, a], VL[E_[q, b]])
            np.add.at(w_, E_[q, a], 1)
        new = w_ > 0
        if not new.any():
            break
        VL[new] = s_[new] / w_[new][:, None]
        known |= new
    say(f"  {was} covered points of {len(V)} got light from their neighbours")
    return VL


def joined(V, T, group=None):
    """One number for all points that lie in the same place and look the same way: splitting triangles leaves many copies of a point."""
    N = np.zeros_like(V)
    n = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    for k in range(3):
        np.add.at(N, T[:, k], n)
    N /= np.maximum(np.linalg.norm(N, axis=1), 1e-12)[:, None]
    key = np.column_stack([np.round(V * 5000), np.round(N * 3), group if group is not None else np.zeros(len(V))])
    return np.unique(key.astype(np.int64), axis=0, return_inverse=True)[1].ravel()


def alone(VL, T):
    """A single dark point among light ones is a point that touches or enters something else. It would show as a black dot."""
    E_ = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)
    E_ = E_[E_[:, 0] != E_[:, 1]]
    a, b, n = np.concatenate([E_[:, 0], E_[:, 1]]), np.concatenate([E_[:, 1], E_[:, 0]]), len(VL)
    for _ in range(2):
        l, c = VL @ Y, np.maximum(np.bincount(a, minlength=n), 1)
        m = np.stack([np.bincount(a, VL[b, k], n) for k in range(3)], 1) / c[:, None]
        dark = l < .4 * (m @ Y)
        few = np.bincount(a, dark[b], n) <= 2
        VL = np.where((dark & few & (c > 2))[:, None], m, VL)
    return VL


def even_out(VL, T, rounds=3, k=.35, same=None):
    """The same evening out along the edges of a mesh. same = number from joined(): copies of a point share their light, or every triangle would show."""
    if same is not None:
        n = same.max() + 1
        m_ = np.stack([np.bincount(same, VL[:, c], n) for c in range(3)], 1) / np.bincount(same, minlength=n)[:, None]
        return even_out(alone(m_, same[T]), same[T], rounds, k)[same]
    E_ = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1), axis=0)
    for _ in range(rounds):
        l = np.log(VL @ Y + 4e-3)
        q = .6 * np.exp(-((l[E_[:, 0]] - l[E_[:, 1]]) / k) ** 2)[:, None]
        s_, w_ = VL.copy(), np.ones((len(VL), 1))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(s_, E_[:, a], VL[E_[:, b]] * q)
            np.add.at(w_, E_[:, a], q)
        VL = s_ / w_
    return VL




def tree_of(lst):
    a_, b_, n_ = [], [], 0
    for it in lst:
        a_.append(it.V)
        b_.append(it.T + n_)
        n_ += len(it.V)
    return BVHTree.FromPolygons(np.concatenate(a_).tolist(), np.concatenate(b_).tolist())


EVERYTHING = [tree_of([i for i in solid if seen_in(i, k) and i.name != CFG["ground"] and not i.open.any()]) for k in WAYS]      # cloth has no inside
for c in VCS:
    V, T, *_ = c["a"]
    c["VL"] = even_out(uncover(c["VL"], V, T, c["home"]), T, same=joined(V, T))
    measure(V[T], c["VL"][T].mean(1), c["home"])
DL = [even_out(uncover(l, a[0], a[1], HOME[o.name]), a[1], 6, .8, joined(a[0], a[1], lf)) for l, (o, a, lf, *_) in zip(DL, DO)]
say("  light per vertex done")
lightstore.tidy(STORE)
say(f"light: {lightstore.hits} parts as before, {lightstore.misses} calculated")
PLL = vertex_light(PO).reshape(-1, 3, 3).mean(1) if cards else None
if cards:                                          # leaves let light through: never quite black
    out_ = np.array([i.col not in ("Ground floor interior", "Upper floor interior", "Cellar") for i in cards])
    PLL = np.maximum(PLL, np.where(out_, .30, .05)[:, None] * np.array([.92, 1, .96]))
exec(compile(open(os.path.join(HERE, "stage3.py"), encoding="utf-8").read(), os.path.join(HERE, "stage3.py"), "exec"))
