# Last part of export_glb.py: builds the web meshes, the collision shape and the start point, and writes the files.
if LIT:
    exec(compile(open(os.path.join(HERE, "lamps.py"), encoding="utf-8").read(), os.path.join(HERE, "lamps.py"), "exec"))
for o in list(S.collection.objects):
    if o.name.startswith(("LM_", "VC", "PLANTS", "DOORS")):
        S.collection.objects.unlink(o)
WEB, TABLE = [], {}
OUTC = bpy.data.collections.new("_out")
S.collection.children.link(OUTC)


def web_material(key, **info):
    if key not in TABLE:
        m = bpy.data.materials.new(key)
        m.use_nodes = True
        m.use_backface_culling = info.get("kind") not in ("cutout", "sheer", "plants")
        TABLE[key] = dict(info)
        TABLE[key]["_m"] = m
    return TABLE[key]["_m"]


# the place itself: all parts but those that are far larger than a house, such as the land around it
_ends = [(i.V.min(0), i.V.max(0)) for i in solid if i.name != CFG["ground"] and np.ptp(i.V, 0).max() < 90]
CORE = np.array([np.min([a for a, _ in _ends], 0) - 1, np.max([b for _, b in _ends], 0) + 1])


def put(name, V, T, uv0, mats_, MI, color=None, uv1=None, leaf=None, whole=False, more=None):
    """One exported mesh. more: three numbers per point under other names, for the lamps. color is stored as given (0..1, already packed). Large ones are cut up, so the phone can skip what is out of view."""
    MI = np.asarray(MI)
    # what lies far out is stored on a coarser grid (pack.mjs), so it must not share a mesh with what one can touch
    out = ((V[T] < CORE[0]) | (V[T] > CORE[1])).any((1, 2)) if leaf is None and not whole and not name.startswith("collider_") else np.zeros(len(T), bool)
    if out.any():
        here = np.zeros(len(V), bool)                # the first ring of what lies outside is in both: where the two grids meet no crack may show
        here[T[~out].ravel()] = True
        for n_, q_ in ((name, ~out | here[T].any(1)), (name + "~far", out)):
            if q_.any():
                put(n_, V, T[q_], uv0[q_], mats_, MI[q_], color, None if uv1 is None else uv1[q_], whole=True, more=more)
        return None
    if len(T) > 9000 and not name.startswith("collider_") and leaf is None:
        c = V[T].mean(1)
        ax = int(np.ptp(c, 0).argmax())
        k = c[:, ax] <= np.median(c[:, ax])
        # whole parts go to one side if possible: each half is rounded on a grid of its own, and a cut through a part would show as a dotted line
        part = parts_of(V, T)
        m = (np.bincount(part, c[:, ax]) / np.bincount(part))[part]
        k = m <= np.median(m) if m.min() < np.median(m) < m.max() else k
        if 0 < k.sum() < len(k):
            for n_, q_ in (("a", k), ("b", ~k)):
                put(name + "." + n_, V, T[q_], uv0[q_], mats_, MI[q_], color, None if uv1 is None else uv1[q_], whole=True, more=more)
            return None
    used_v, inv = np.unique(T.ravel(), return_inverse=True)
    o = solid_mesh(name, V[used_v], inv.reshape(-1, 3), uv0, MI, mats_)
    if uv1 is not None:
        o.data.uv_layers.new(name="LM").data.foreach_set("uv", np.asarray(uv1, np.float32).ravel())
        o.data.uv_layers["UVMap"].active_render = True
    if color is not None:
        c = o.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
        c.data.foreach_set("color", np.column_stack([color[used_v], np.ones(len(used_v))]).astype(np.float32).ravel())
        o.data.color_attributes.active_color = c
        o.data.color_attributes.render_color_index = 0
    for k_, v_ in (more or {}).items():
        o.data.attributes.new(k_, "FLOAT_VECTOR", "POINT").data.foreach_set("vector", np.asarray(v_, np.float32)[used_v].ravel())
    if leaf is not None:                           # which leaf each point belongs to
        o.data.attributes.new("_LEAF", "FLOAT", "POINT").data.foreach_set("value", np.asarray(leaf, np.float32)[used_v])
    S.collection.objects.unlink(o)
    OUTC.objects.link(o)
    WEB.append(o)
    return o


pack = lambda l: np.sqrt(np.clip(l / RANGE, 0, 1))
tileof = lambda n: TILES[n]["file"] if n in TILES else None

COARSE = {g["name"] for g in CFG["lightmaps"] if g.get("coarse")}


def borrow(v, t, uv, light, own=None):
    """A rounded edge is narrower than a pixel of the light map and would come out black: it takes the light of the wider face beside it.

    own = triangles that have light of their own, see thin_edges() in stage2.py. A face that is covered by something else, like the top of a moulding under a table top, is black itself and lends nothing. Edges
    with no other neighbour take the light of the nearest visible face that looks the same way."""
    P = v[t]
    e = np.stack([np.linalg.norm(P[:, (k + 1) % 3] - P[:, k], axis=1) for k in range(3)], 1)
    nrm = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    big = np.linalg.norm(nrm, axis=1)
    nrm /= np.maximum(big, 1e-12)[:, None]
    todo = big / np.maximum(e.max(1), 1e-9) < .024 if own is None else ~own
    pos = np.unique(np.round(v, 4), axis=0, return_inverse=True)[1].ravel()[t]
    uv, was, slim = uv.copy(), int(todo.sum()), todo.copy()
    n = len(light)
    lum = lambda q: light[(q[..., 1] * n).astype(int).clip(0, n - 1), (q[..., 0] * n).astype(int).clip(0, n - 1)]
    bright = np.stack([lum((uv * np.array(w)[None, :, None]).sum(1)) for w in ((1 / 3, 1 / 3, 1 / 3), (.7, .15, .15), (.15, .7, .15), (.15, .15, .7))]).max(0)
    better = lambda new, old: new > old if min(new, old) < .35 * max(new, old) else new < old      # of two neighbours the darker, or bright lines show along edges; but not one that lies in deep shade
    dark = bright < .04 * np.median(bright[~todo]) if (~todo).any() else np.zeros(len(t), bool)
    covered = dark & ~todo
    for _ in range(14):                            # from both sides towards the middle, also round a curved edge
        near = {}
        narrow = np.zeros(int(pos.max()) + 1, bool)
        narrow[pos[todo].ravel()] = True
        for i in np.flatnonzero(~todo & ~covered & narrow[pos].any(1)):
            for k in range(3):
                a, b = pos[i, k], pos[i, (k + 1) % 3]
                near.setdefault((a, b) if a < b else (b, a), []).append((i, uv[i, k], uv[i, (k + 1) % 3]) if a < b else (i, uv[i, (k + 1) % 3], uv[i, k]))
        done = []
        for i in np.flatnonzero(todo):
            best = None
            for k in range(3):                     # the neighbour that faces most nearly the same way; round a sharp corner the light is another
                a, b = pos[i, k], pos[i, (k + 1) % 3]
                for j, ua, ub in near.get((a, b) if a < b else (b, a), ()) if a != b else ():
                    like = float(nrm[i] @ nrm[j])
                    if like > .35 and (best is None or like > best[0] + .05 or like > best[0] - .05 and better(bright[j], best[4])):
                        best = (like, k, *((ua, ub) if a < b else (ub, ua)), bright[j])
            if best:
                _, k, ua, ub, got = best
                c = P[i, (k + 2) % 3]
                uv[i, k], uv[i, (k + 1) % 3] = ua, ub
                uv[i, (k + 2) % 3] = ua if np.linalg.norm(c - P[i, k]) < np.linalg.norm(c - P[i, (k + 1) % 3]) else ub
                done.append((i, got))
        if not done:
            break
        for i, got in done:
            todo[i], bright[i], dark[i] = False, got, False
    mine = np.flatnonzero(slim & ~todo)
    for _ in range(6):                             # the triangles of one flat edge agree on one light, or it would be split along its diagonal
        near = {}
        for i in mine:
            for k in range(3):
                a, b = pos[i, k], pos[i, (k + 1) % 3]
                near.setdefault((a, b) if a < b else (b, a), []).append((i, uv[i, k], uv[i, (k + 1) % 3]) if a < b else (i, uv[i, (k + 1) % 3], uv[i, k]))
        done = []
        for i in mine:
            best = None
            for k in range(3):
                a, b = pos[i, k], pos[i, (k + 1) % 3]
                for j, ua, ub in near[(a, b) if a < b else (b, a)] if a != b else ():
                    if j != i and nrm[i] @ nrm[j] > .999 and abs(bright[j] - bright[i]) > .05 * bright[i] and better(bright[j], bright[i]) and (best is None or better(bright[j], best[3])):
                        best = (k, *((ua, ub) if a < b else (ub, ua)), bright[j])
            if best:
                done.append((i, *best))
        if not done:
            break
        for i, k, ua, ub, got in done:
            c = P[i, (k + 2) % 3]
            uv[i, k], uv[i, (k + 1) % 3], bright[i] = ua, ub, got
            uv[i, (k + 2) % 3] = ua if np.linalg.norm(c - P[i, k]) < np.linalg.norm(c - P[i, (k + 1) % 3]) else ub
    left, lit, far = np.flatnonzero(todo & dark), np.flatnonzero(~todo & ~dark & (big > 1e-9)), 0
    if len(left) and len(lit):
        tree = BVHTree.FromPolygons(v.tolist(), t[lit].tolist())
        for i in left:
            near = [(d_ + .1 * (nrm[lit[j]] @ nrm[i] < .6), lit[j]) for _, _, j, d_ in tree.find_nearest_range(Vector(P[i].mean(0)), .08) if nrm[lit[j]] @ nrm[i] > -.1]      # one that looks another way only if there is no other
            if not near:
                continue
            j = min(near)[1]
            a, b, c = P[j]
            M_ = np.stack([b - a, c - a], 1)
            w = np.linalg.lstsq(M_, (P[i] - a).T, rcond=None)[0].T      # where the corners lie on that face, kept inside it
            w = np.column_stack([1 - w.sum(1), w]).clip(0, 1)
            uv[i], far = (w / w.sum(1, keepdims=True)) @ uv[j], far + 1
    say(f"  {was - int(todo.sum())} of {was} narrow triangles take the light of their neighbours, {far} of {len(left)} dark ones that of the nearest visible face; {int(covered.sum())} covered faces lend nothing")
    return uv


# large faces with light maps. Plain colours share one material and keep the colour per vertex
for name, size, o, im, names in LMO:
    me = o.data
    n = len(me.polygons)
    v = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", v)
    v = v.reshape(-1, 3)
    t = np.empty(n * 3, np.int32)
    me.loops.foreach_get("vertex_index", t)
    t = t.reshape(-1, 3)
    mi = np.empty(n, np.int32)
    me.polygons.foreach_get("material_index", mi)
    u0, u1 = np.empty(n * 6, np.float32), np.empty(n * 6, np.float32)
    me.uv_layers["UVMap"].data.foreach_get("uv", u0)
    me.uv_layers["LM"].data.foreach_get("uv", u1)
    u0, u1 = u0.reshape(-1, 3, 2), u1.reshape(-1, 3, 2)
    u1 = borrow(v, t, u1, LIGHT[name], OWN.get(name))
    night = LAMP_MAPS.get(name) if LIT else None
    lamps = dict(lamp_map=night["number"]) if night else {}
    for gloss in (False, True):
        plain = [i for i, x in enumerate(names) if x not in TILES and (by[x].kind == "gloss") == gloss]
        q = np.isin(mi, plain)
        if q.any():
            col = np.zeros((n, 3))
            # a second light map, for the other layout, comes along with the first
            twice = [dict(light=f"light_{name}@{k}.png", range=LMAX[f"{name}@{k}"]) for k in WAYS if k] if name in TWICE else []
            for i in plain:
                col[mi == i] = by[names[i]].color
            tv = v[t[q]].reshape(-1, 3)
            m = web_material(f"{name}{' gloss' if gloss else ''}", kind="gloss" if gloss else "matt", light=f"light_{name}.png", range=LMAX[name], coarse=name in COARSE, plain=name in ONE, vertex="colour", others=twice, **lamps)
            put(f"{name} plain{' gloss' if gloss else ''}", tv, np.arange(len(tv)).reshape(-1, 3), np.zeros((q.sum(), 3, 2)), [m], np.zeros(q.sum()), np.repeat(np.sqrt(np.clip(col[q], 0, 1)), 3, 0), u1[q])
    for i, x in enumerate(names):
        q = mi == i
        if x in TILES and q.any():
            twice = [dict(light=f"light_{name}@{k}.png", range=LMAX[f"{name}@{k}"]) for k in WAYS if k] if name in TWICE else []
            m = web_material(f"{name} | {x}", kind=by[x].kind, light=f"light_{name}.png", range=LMAX[name], coarse=name in COARSE, plain=name in ONE, map=tileof(x), wrap=TILES[x]["wrap"], others=twice, **lamps)
            put(f"{name} | {x}", v, t[q], u0[q], [m], np.zeros(q.sum()), None, u1[q])

if LIT:                                            # the pictures of the lamps hang on a speck of their own, which the viewer never draws
    for k, f_ in enumerate(ATLASES):
        put(f"lamps_atlas{k}", np.array([(0, 0, 0), (.001, 0, 0), (0, .001, 0)]) + CORE.mean(0), np.array([(0, 1, 2)]), np.zeros((1, 3, 2)), [web_material(f"lamps atlas {k}", kind="atlas", light=f_)], np.zeros(1))


def near_lamps(light_, number):
    """Eight groups at every point, as the attributes that carry them: three numbers fit into one."""
    a_ = np.pad(light_, ((0, 0), (0, 1))).reshape(len(light_), 3, 3)
    b_ = np.pad(number, ((0, 0), (0, 1))).reshape(len(number), 3, 3)
    return {f"_{n_}{c_}": x_[:, k_] for n_, x_ in (("LAMP", a_), ("LID", b_)) for k_, c_ in enumerate("ABC")}


# small things with light per vertex; `leaf` = number of the door leaf of every point, for what moves
def small(prefix, V, T, U, M, names, VL, leaf=None, night=None):
    lamps = dict(small_lamps=True) if night else {}
    q_plain = {}
    for i, x in enumerate(names):
        m, q = by[x], M == i
        if not q.any():
            continue
        if x in TILES:
            w = web_material(f"small | {x}", kind=m.kind, map=tileof(x), wrap=TILES[x]["wrap"], vertex="light", **lamps)
            put(f"{prefix} | {x}", V, T[q], U[q], [w], np.zeros(q.sum()), pack(VL), leaf=leaf, more=near_lamps(*night) if night else None)
        elif m.kind != "mirror":                   # mirrors follow below, one by one
            q_plain.setdefault("metal" if m.kind == "metal" else "gloss" if m.kind == "gloss" else "sheer" if m.kind == "sheer" else "matt", []).append((i, m))
    for kind, lst in q_plain.items():
        ts, cs, vs, ls, n, ns = [], [], [], [], 0, []
        for i, m in lst:
            t = T[M == i]
            idx, inv = np.unique(t.ravel(), return_inverse=True)
            vs.append(V[idx])
            ts.append(inv.reshape(-1, 3) + n)
            shines = m.kind == "lit" and not night
            cs.append(pack(np.array(m.emit) + np.array(m.color) * VL[idx]) if shines else pack(np.array(m.color) * VL[idx]))
            if night:                              # the lamps need the colour by itself
                a_, i_, c_ = night[0][idx].copy(), night[1][idx].copy(), np.tile(np.array(m.color, float), (len(idx), 1))
                if m.kind == "lit":                # shines by day and by night
                    a_[:], i_[:], c_[:] = 0, 0, np.array(m.emit) / max(m.emit)
                    a_[:, 0] = math.sqrt(min(1, max(m.emit) / RANGE))
                if m.name in GLOW:                 # lamp glass shines in the colour of its lamp
                    c_[(a_ ** 2 * RANGE > .9 * GLOW[m.name]).any(1)] = GLOW_COLOUR.get(m.name, (1, 1, 1))
                ns.append((a_, i_, np.sqrt(np.clip(c_, 0, 1))))
            if leaf is not None:
                ls.append(leaf[idx])
            n += len(idx)
        w = web_material(f"small {kind}", kind=kind, vertex="light", **(dict(small_lamps=True, own_colour=True) if night else {}))
        more = {**near_lamps(*(np.concatenate([x[j] for x in ns]) for j in (0, 1))), "_LALB": np.concatenate([x[2] for x in ns])} if night else None
        ts = np.concatenate(ts)
        put(f"{prefix} {kind}", np.concatenate(vs), ts, np.zeros((len(ts), 3, 2)), [w], np.zeros(len(ts)), np.concatenate(cs), leaf=np.concatenate(ls) if leaf is not None else None, more=more)


for c in VCS:
    small(tag(c["home"]) + "small", *c["a"], c["VL"], night=c.get("NL"))
# what moves is kept as it lies on its leaf: the viewer adds the place of the leaf
INV = np.linalg.inv(LEAF_REST) if LEAVES else None
on_leaf = lambda v, lf: (np.einsum("nij,nj->ni", INV[lf][:, :3, :3], v / UNIT) + INV[lf][:, :3, 3]) * UNIT
for home in range(-1, len(LAYOUTS)):
    n, vs, ts, us, ms, ls, cs, names, nl = 0, [], [], [], [], [], [], [], []
    for (o, a, lf, *_), l, nl_ in [q for q in zip(DO, DL, DNL if LIT else DO) if HOME[q[0][0].name] == home]:
        ix = np.array([names.index(x) if x in names else (names.append(x), len(names) - 1)[1] for x in a[4]])
        vs.append(on_leaf(a[0], lf))
        ts.append(a[1] + n)
        us.append(a[2])
        ms.append(ix[a[3]])
        ls.append(lf)
        cs.append(l)
        nl.append(nl_)
        n += len(lf)
    if vs:
        small(tag(home) + "doors", np.concatenate(vs), np.concatenate(ts), np.concatenate(us), np.concatenate(ms), names, np.concatenate(cs), np.concatenate(ls), night=(np.concatenate([x[0] for x in nl]), np.concatenate([x[1] for x in nl])) if LIT else None)

# every mirror is an object of its own, because each one shows its own room
from mathutils.bvhtree import BVHTree
SPACE = [tree_of([i for i in solid if i.leaf < 0 and seen_in(i, k)]) for k in WAYS]
free = lambda c, d, home: SPACE[max(0, home)].ray_cast(Vector(c) + Vector(d).normalized() * .03, Vector(d), 9)[3] or 9
k = 0
for it in vc + moving:
    q = np.array([m.kind == "mirror" for m in it.mats])[np.minimum(it.MI, len(it.mats) - 1)]
    if not q.any():
        continue
    t = it.T[q]
    n_ = np.cross(it.V[t[:, 1]] - it.V[t[:, 0]], it.V[t[:, 2]] - it.V[t[:, 0]])
    ar = np.linalg.norm(n_, axis=1)
    main = n_[ar.argmax()] / ar.max()              # panes look one way; their edges do not matter
    side = np.round(n_ / np.maximum(ar, 1e-9)[:, None], 1)
    for d in np.unique(side[ar > .3 * ar.max()], axis=0):
        f = (side == d).all(1)
        c_ = it.V[t[f]].reshape(-1, 3).mean(0)
        if ar[f].sum() / 2 > .02 and free(c_, d, it.layout) >= free(c_, -d, it.layout):      # not the back of the glass
            put(f"mirror {k} {tag(it.layout)}".rstrip() + (f" leaf {it.leaf} end" if it.leaf >= 0 else ""), on_leaf(it.V, np.full(len(it.V), it.leaf)) if it.leaf >= 0 else it.V, t[f], np.zeros((f.sum(), 3, 2)), [web_material("mirror", kind="mirror")], np.zeros(f.sum()))
            k += 1

# glass and water
for kind, home in ((k, h) for k in ("glass", "frosted", "water") for h in range(-1, len(LAYOUTS))):
    for on_door in (False, True):
        n, vs, ts, ls = 0, [], [], []
        for it in clear:
            k = np.array([m.kind == kind for m in it.mats])[np.minimum(it.MI, len(it.mats) - 1)]
            if k.any() and (it.leaf >= 0) == on_door and it.layout == home:
                lf = np.full(len(it.V), it.leaf)
                vs.append(on_leaf(it.V, lf) if on_door else it.V)
                ts.append(it.T[k] + n)
                ls.append(lf)
                n += len(it.V)
        if vs:
            ts = np.concatenate(ts)
            c = next(m.color for m in MATS.values() if m.kind == kind)
            put(tag(home) + ("doors " if on_door else "") + kind, np.concatenate(vs), ts, np.zeros((len(ts), 3, 2)), [web_material(kind, kind=kind, colour=[round(float(x), 3) for x in c])], np.zeros(len(ts)), leaf=np.concatenate(ls) if on_door else None)

for home in sorted({i.layout for i in cards}):            # those that all layouts share, then those of each layout
    vs, ts, us, cs, n, ns = [], [], [], [], 0, []
    for j_, (it, l) in enumerate(zip(cards, PLL)):
        if it.layout != home:
            continue
        W = np.array(it.ob.matrix_world)
        for q in CARD[it.src]:
            p = np.array([x[0] for x in q]) @ W[:3, :3].T + W[:3, 3]
            u = np.array([x[1:] for x in q])
            vs.append(p * UNIT)
            ts += [(n, n + 1, n + 2), (n, n + 2, n + 3)]
            us += [u[[0, 1, 2]], u[[0, 2, 3]]]
            h = np.array([.5, .5, 1.0, 1.0]) if abs(p[0, 2] - p[2, 2]) > 1e-3 else np.array([.85] * 4)
            cs.append(pack(np.maximum(l * .75, .02) * h[:, None]))          # leaves look in all directions, not only at the sun
            if LIT:
                top_ = np.resize(np.argsort(-PNL[j_]), 8)[:8]
                ns.append((np.sqrt(np.clip(PNL[j_][top_] * .75 * h[:, None] / RANGE, 0, 1)), np.tile(top_, (4, 1))))
            n += 4
    put(tag(home) + "plants", np.concatenate(vs), np.array(ts), np.array(us), [web_material("plants near lamps" if LIT else "plants", kind="plants", map="plants.png", wrap="clamp", vertex="light", **(dict(small_lamps=True) if LIT else {}))], np.zeros(len(ts)), np.concatenate(cs),
        more=near_lamps(*(np.concatenate([x[j] for x in ns]) for j in (0, 1))) if LIT else None)

# ------------------------------------------------------------------ what you can bump into
passes = lambda n: n.startswith("nocollide_") or has(n, CFG["nocollide"]) and not has(n, CFG["solid"])
SHAPES = [([], []) for _ in range(len(LAYOUTS) + 1)]      # the shared one last, so that -1 finds it


def add_shape(v, t):
    cv, ct = SHAPES[HERE_]
    ct.append(t + sum(len(x) for x in cv))
    cv.append(v)


HERE_ = -1


named = any(o.name.startswith("nocollide_") for o in bpy.data.objects)
if special:
    for o in special:
        v, t, _, _ = arrays(o.data)
        W = np.array(o.matrix_world)
        add_shape((v @ W[:3, :3].T + W[:3, 3]) * UNIT, t)
skipped, weight = 0, collections.Counter()
for it in solid:
    HERE_ = it.layout
    n0 = sum(len(t) for t in SHAPES[HERE_][1])
    if special and it.name != CFG["ground"]:
        continue
    if not len(it.solid[1]):
        continue
    if it.leaf >= 0:                               # doors have a box of their own that comes and goes
        continue
    if passes(it.name):
        skipped += 1
        continue
    if it.name == CFG["ground"]:
        add_shape(it.V, it.T)
        continue
    # parts of an object that hang together
    V_, T_ = it.solid
    key, inv = np.unique(np.round(V_, 4), axis=0, return_inverse=True)
    t = inv.ravel()[T_]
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
    for grp in np.split(order, np.flatnonzero(np.diff(comp[order])) + 1):
        tt = t[grp]
        ids, iv = np.unique(tt.ravel(), return_inverse=True)
        pts = key[ids]
        if np.ptp(pts, 0).max() < .07:
            continue
        if len(tt) <= 60 or it.lm and len(tt) <= 400:
            add_shape(pts, iv.reshape(-1, 3))
            continue
        if np.ptp(pts, 0).max() > 1.2:             # a wall of tiles may have a door in it: join what lies in one plane instead of wrapping it up
            bm = bmesh.new()
            vs_ = [bm.verts.new(c) for c in pts]
            for a_ in iv.reshape(-1, 3):
                if len(set(a_)) == 3:
                    try:
                        bm.faces.new([vs_[k] for k in a_])
                    except ValueError:             # the same triangle twice
                        pass
            bm.normal_update()                     # new faces have no direction yet, and without it nothing counts as one plane
            bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(3), verts=bm.verts, edges=bm.edges)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.verts.index_update()
            hv, ht = np.array([x.co for x in bm.verts]).reshape(-1, 3), np.array([[x.index for x in f.verts] for f in bm.faces]).reshape(-1, 3)
            bm.free()
            # never a hull round land or a long wall: it would close the hole in which the cellar lies, and be a floor in the middle of its rooms
            if 0 < len(ht) <= 700 or np.ptp(pts, 0).max() > 10:
                add_shape(hv, ht)
                continue
        bm = bmesh.new()
        for c in pts[:: max(1, len(pts) // 400)]:
            bm.verts.new(c)
        try:
            bmesh.ops.convex_hull(bm, input=bm.verts)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            bm.verts.index_update()
            hv = np.array([x.co for x in bm.verts])
            ht = np.array([[x.index for x in f.verts] for f in bm.faces if len(f.verts) == 3])
            if len(ht):
                add_shape(hv, ht)
        finally:
            bm.free()
    weight[it.name] += sum(len(t) for t in SHAPES[HERE_][1]) - n0
HERE_ = -1
say("heaviest collision shapes", weight.most_common(12))
if gr:                                             # the edge of the plot
    lo_, hi_ = gr[0].V.min(0) + .4, gr[0].V.max(0) - .4
    for a_, b_ in (((lo_[0], lo_[1]), (hi_[0], lo_[1])), ((hi_[0], lo_[1]), (hi_[0], hi_[1])), ((hi_[0], hi_[1]), (lo_[0], hi_[1])), ((lo_[0], hi_[1]), (lo_[0], lo_[1]))):
        add_shape(np.array([(*a_, lo_[2] - 2), (*b_, lo_[2] - 2), (*b_, hi_[2] + 4), (*a_, hi_[2] + 4)]), np.array([(0, 1, 2), (0, 2, 3)]))
for x0_, y0_, x1_, y1_, z0_, z1_ in CFG.get("guards", []):      # where nobody may go, though nothing stands there: x0, y0, x1, y1, z0, z1 in Blender's metres
    add_shape(np.array([(x_, y_, z_) for z_ in (z0_, z1_) for x_, y_ in ((x0_, y0_), (x1_, y0_), (x1_, y1_), (x0_, y1_))]) * UNIT,
              np.array([(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), *[t for i in range(4) for t in ((i, (i + 1) % 4, 4 + (i + 1) % 4), (i, 4 + (i + 1) % 4, 4 + i))]]))
REPORT["collision_triangles"], REPORT["walk_through_objects"] = 0, skipped
for nm, (cv, ct) in zip([f"collider_layout{k}" for k in range(len(LAYOUTS))] + ["collider_world"], SHAPES):
    if cv:
        cv, ct = np.concatenate(cv), np.concatenate(ct)
        put(nm, cv, ct, np.zeros((len(ct), 3, 2)), [web_material("collider", kind="collider")], np.zeros(len(ct)))
        REPORT["collision_triangles"] += len(ct)
say("collision shape", REPORT["collision_triangles"], "triangles;", skipped, "objects can be walked through")

# ------------------------------------------------------------------ invented hills around the plot, with meadow and trees
if CFG["hills"] and gr:
    g = gr[0].V
    lo_, hi_ = g.min(0), g.max(0)
    c = (lo_ + hi_) / 2
    N_ = 160
    rng = np.random.default_rng(3)
    ph = rng.uniform(0, 6.28, (6, 2))
    tree = BVHTree.FromPolygons([tuple(p) for p in g], [tuple(map(int, t)) for t in gr[0].T])
    wave = lambda x, y: sum(math.sin(x / w + ph[s][0]) * math.cos(y / (w * 1.3) + ph[s][1]) * h for s, (w, h) in enumerate(((31, 1.6), (57, 3.5), (95, 8), (160, 16))))
    wood = lambda x, y: math.sin(x / 47 + 1.3) * math.cos(y / 39 + .4) + .6 * math.sin(x / 19 - y / 23 + 2.2) + .35 * math.sin(x / 9 + y / 11)          # where trees grow
    REF = {}

    def hill(a_, r):
        """Point on the hills: direction a_, r metres beyond the edge of the plot."""
        d = np.array([math.cos(a_), math.sin(a_)])
        k = min((hi_[0] - c[0]) / max(1e-6, abs(d[0])), (hi_[1] - c[1]) / max(1e-6, abs(d[1]))) - .02
        i = round(a_ / (2 * math.pi) * 720) % 720
        if i not in REF:
            e = c[:2] + d * k
            h = tree.ray_cast(Vector((*e, hi_[2] + 5)), Vector((0, 0, -1)))[0]
            REF[i] = h.z if h else lo_[2]
        q = c[:2] + d * (k + r)
        f = 1 - math.exp(-r / 70)
        return q[0], q[1], REF[i] * (1 - f) + (c[2] - 6 + r * .10) * f + wave(*q) * f
    near = next((n for n in TILES if "Meadow" in n), None)
    base = np.array(by[near].color) if near else np.array((.12, .15, .05))
    R_ = [0, 3, 9, 22, 45, 80, 130, 200, 300, 430]
    vs, cs, us = [], [], []
    for r in R_:
        for i in range(N_):
            q = hill(2 * math.pi * i / N_, r)
            m_, far_ = .5 + .5 * math.sin(q[0] / 13 + 1) * math.cos(q[1] / 17), min(1, r / 430)
            under = .72 if r > 25 and wood(q[0], q[1]) > .35 else 1.0          # darker ground below the trees
            col = base * (1.0 + .25 * m_) * under * (1 - .55 * far_) + np.array((.045, .075, .095)) * far_ * 1.6
            vs.append(q)
            cs.append(col / base if near else col)
            us.append((q[0] / 7, q[1] / 7))
    ts = [(j * N_ + i, j * N_ + (i + 1) % N_, (j + 1) * N_ + (i + 1) % N_) for j in range(len(R_) - 1) for i in range(N_)] + [(j * N_ + i, (j + 1) * N_ + (i + 1) % N_, (j + 1) * N_ + i) for j in range(len(R_) - 1) for i in range(N_)]
    ts = np.array(ts)[:, ::-1]
    put("hills", np.array(vs), ts, np.array(us)[ts] if near else np.zeros((len(ts), 3, 2)), [web_material("hills", kind="matt", vertex="light", **(dict(map=tileof(near), wrap="repeat") if near else {}))], np.zeros(len(ts)), pack(np.array(cs)))
    if HILL:                                       # two crossed pictures per tree
        vs, ts, us, cs, n, placed = [], [], [], [], 0, 0
        kinds = list(HILL.values())
        for _ in range(9000):
            r = 26 + 300 * rng.random() ** 1.5
            x, y, z = hill(rng.uniform(0, 2 * math.pi), r)
            if wood(x, y) < .35 + .5 * rng.random() or placed >= CFG["hill_tree_count"]:
                continue
            q = kinds[rng.integers(len(kinds))]
            size, t_, side = rng.uniform(6, 12), rng.uniform(0, 6.28), rng.choice((-1, 1))
            l = np.array((1.0, 1.02, .92)) * rng.uniform(.8, 1.15) + np.array((.10, .16, .24)) * r / 300
            for k in (0, 1):
                c1, s1 = math.cos(t_ + k * math.pi / 2), math.sin(t_ + k * math.pi / 2)
                p = np.array([(x_[0][0] * c1 * side, x_[0][0] * s1 * side, x_[0][2]) for x_ in q]) * size + (x, y, z - .3)
                u = np.array([x_[1:] for x_ in q])
                vs.append(p)
                ts += [(n, n + 1, n + 2), (n, n + 2, n + 3)]
                us += [u[[0, 1, 2]], u[[0, 2, 3]]]
                cs.append(pack(l * np.array([.62, .62, 1.0, 1.0])[:, None]))
                n += 4
            placed += 1
        put("plants on the hills", np.concatenate(vs), np.array(ts), np.array(us), [web_material("plants", kind="plants", map="plants.png", wrap="clamp", vertex="light")], np.zeros(len(ts)), np.concatenate(cs))
        say("trees on the hills:", placed)

# ------------------------------------------------------------------ doors: their way from shut to open, and a box around each leaf
def yup(M):
    """Place and turn for the web: x, z, -y; the turn as a quaternion."""
    m = Matrix(M.tolist())
    p, q = m.translation * UNIT, m.to_quaternion()
    return [round(float(v), 5) for v in (p.x, p.z, -p.y, q.x, q.z, -q.y, q.w)]


def between(a, b, t):
    """The same step the viewer takes between two places."""
    a, b = Matrix(a.tolist()), Matrix(b.tolist())
    return np.array(Matrix.LocRotScale(a.translation.lerp(b.translation, t), a.to_quaternion().slerp(b.to_quaternion(), t), None))


ybox = lambda v: [round(float(q), 4) for q in (v[:, 0].min(), v[:, 2].min(), (-v[:, 1]).min(), v[:, 0].max(), v[:, 2].max(), (-v[:, 1]).max())]
DOORS = {}
for i, (n, c) in enumerate(zip(LEAVES, LEAF_CTRL)):
    mine = [it for it in solid if it.leaf == i and len(it.solid[1])]
    if not mine:
        continue
    mine = [it for it in mine if it.layout < 0] or mine      # a shared door may wear a face that belongs to one layout only
    vs = [on_leaf(it.solid[0], np.full(len(it.solid[0]), i)) for it in mine]      # everything, panes and frames
    main = vs[int(np.argmax([np.prod(np.sort(np.ptp(v, 0))[1:]) for v in vs]))]      # the leaf itself, without handles
    P = PATH[i]
    corners_ = np.array([(x, y, z, 1) for x in (main[:, 0].min(), main[:, 0].max()) for y in (main[:, 1].min(), main[:, 1].max()) for z in (main[:, 2].min(), main[:, 2].max())]) / (UNIT, UNIT, UNIT, 1)
    off = max(np.abs(corners_ @ (between(P[0], P[-1], k / (STEPS - 1)) - P[k]).T).max() for k in range(STEPS))
    keys = [P[0], P[-1]] if off < .002 else list(P)
    # a way through, or a cupboard? Tall enough to walk through, and more than a cupboard's depth of free room on both sides
    lo_, hi_ = main.min(0), main.max(0)
    d = np.zeros(3)
    d[np.argmin(hi_ - lo_)] = 1
    R3 = P[0][:3, :3]
    mid, nrm = (R3 @ ((lo_ + hi_) / 2 / UNIT) + P[0][:3, 3]) * UNIT, R3 @ d
    wide = np.sort(hi_ - lo_)[1]
    along, off_ = np.cross(nrm, (0, 0, 1)), min(.22, wide * .3)      # a little to the left and right as well, past a basin or a partition
    room = min(max(SPACE[max(0, mine[0].layout)].ray_cast(Vector(mid + nrm * s_ * .06 + along * a_ + (0, 0, z_)), Vector(nrm * s_), 9)[3] or 9 for z_ in (-.25, 0, .25) for a_ in (-off_, 0, off_)) for s_ in (-1, 1))
    e = DOORS.setdefault(c, dict(name=re.sub(r"\s*\(.*", "", c), open=1.0 if any(c.startswith(k) for k in CFG.get("starts_open", [])) else REST[c], leaves=[], **(dict(layout=mine[0].layout) if mine[0].layout >= 0 else {})))
    tall = np.ptp((corners_ @ P[0].T)[:, 2]) * UNIT
    clear_ = any(m.kind == "glass" for it in mine for m in it.mats)          # one can look through it
    e["leaves"].append(dict(i=i, clear=clear_, keys=[yup(k) for k in keys], box=ybox(main), all=ybox(np.concatenate(vs)), way=bool(room > (1.0 if tall > 1.85 else 1.1) and tall > .9 and wide > .45) and "blind" not in c.lower() and not any(c.startswith(k) for k in CFG.get("stays", [])),
                            **({"stays": True} if any(c.startswith(k) for k in CFG.get("stays", [])) else {}), **({"on": RIDES[i]} if i in RIDES else {})))
DOORS = list(DOORS.values())
REPORT["doors"], REPORT["door_leaves"] = len(DOORS), sum(len(d["leaves"]) for d in DOORS)
say("doors:", len(DOORS), "with", REPORT["door_leaves"], "leaves; ways through:", [d["name"] for d in DOORS if any(l["way"] for l in d["leaves"])])

# ------------------------------------------------------------------ start point
sp = next((o for o in bpy.data.objects if o.name.lower() == "spawn" and o.type == "EMPTY"), None)
if sp:
    pos, d = np.array(sp.matrix_world.translation) * UNIT, sp.matrix_world.to_3x3() @ Vector((0, 1, 0))
    yaw = math.degrees(math.atan2(-d.x, d.y))
elif "on" in CFG["spawn"]:                         # on one object, looking at another
    mid = lambda n: next((i.V.min(0) + i.V.max(0)) / 2 for i in solid if i.name == n)
    a_, b_ = mid(CFG["spawn"]["on"]), mid(CFG["spawn"]["towards"])
    pos, yaw = a_, math.degrees(math.atan2(a_[0] - b_[0], b_[1] - a_[1]))
else:
    pos, yaw = np.array(CFG["spawn"]["position"], float), float(CFG["spawn"]["yaw"])
if not sp:
    REPORT["notes"].append("no Empty called 'spawn' in the .blend: the position in models.json is used")
if not named:
    REPORT["notes"].append("no objects called nocollide_*: the word list in models.json decides what can be walked through")
if not special:
    REPORT["notes"].append("no objects called collider_*: collisions use simplified copies of the visible objects")
e = bpy.data.objects.new("spawn_", None)
OUTC.objects.link(e)
e.location, e.rotation_euler[2] = pos, math.radians(yaw)
if sp:
    sp.name = "spawn_source"
e.name = "spawn"

bpy.ops.object.select_all(action="DESELECT")
for o in list(OUTC.objects):
    o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "scene.glb"), export_format="GLB", use_selection=True, export_apply=False, export_image_format="NONE", export_materials="EXPORT",
                          export_vertex_color="ACTIVE", export_active_vertex_color_when_no_material=True, export_all_vertex_colors=False, export_animations=False, export_cameras=False, export_lights=False, export_yup=True, export_normals=True, export_tangents=False, export_extras=False, export_attributes=True)
for v in TABLE.values():
    v.pop("_m")
light = [sorted((*map(int, k), round(float(v[0] / v[1]) ** 2, 3)) for k, v in g.items() if v[1] > .05) for g in GRIDS]
REPORT["triangles_after"] = int(sum(len(o.data.polygons) for o in WEB if not o.name.startswith("collider_")))
REPORT["materials_before"], REPORT["materials_after"] = len(used), len(TABLE)
STRIPS = []                                        # long narrow things that shine: the viewer draws a halo round them
for it in solid:
    lit_ = next((m for m in it.mats if m.kind == "lit"), None)
    if not lit_ or it.leaf >= 0:
        continue
    mid = it.V.mean(0)
    axis = np.linalg.svd(it.V - mid, full_matrices=False)[2][0]
    s_ = (it.V - mid) @ axis
    mid = mid + axis * (s_.max() + s_.min()) / 2
    off_ = np.linalg.norm((it.V - mid) - np.outer((it.V - mid) @ axis, axis), axis=1).max() * 2
    if np.ptp(s_) > max(.2, 8 * off_):
        a_, b_ = mid - axis * np.ptp(s_) / 2, mid + axis * np.ptp(s_) / 2
        STRIPS.append([round(float(x), 4) for x in (*a_, *b_, off_)] + [round(float(x), 3) for x in lit_.emit] + [it.layout])
json.dump(dict(range=RANGE, sky=SKY, title=CFG["title"], materials=TABLE, light=light, doors=DOORS, strips=STRIPS, **(dict(lamps=OUT_LAMPS) if LIT else {})), open(os.path.join(OUT, "scene.json"), "w"))
json.dump(REPORT, open(os.path.join(OUT, "report.json"), "w"), indent=1)
say("triangles", REPORT["triangles_before"], "->", REPORT["triangles_after"], "| materials", len(used), "->", len(TABLE))
for x in sorted(set(REPORT["notes"])):
    say("NOTE", x)
say("DONE")
