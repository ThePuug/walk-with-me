# Lamps that a visitor can switch. Runs inside export_glb.py at the beginning of stage3.py, when the daylight is done, if "lamps" stands in models.json.
#
# Light adds up. So the daylight is baked without any lamp, and here every group of lamps once more by itself, in grey: three groups at a time, as the red, green
# and blue of one light. When something is switched, the viewer adds up the groups that are on, each in its own colour, into one light map for the lamps. It gets
# them as blocks of 64 x 64 points, without those that stay dark. Small things keep the eight groups that light them most, at every point.
#
# In the .blend: property `lamp` = name of the group, on light objects and on what glows; `switch` = the groups of a switch from left to right, "Table|Island", on
# the plate, with `along` = the direction from left to right.
with open(os.path.join(HERE, "lamps.py"), "rb") as f_:
    LAMP_METHOD = METHOD + os.environ.get("LAMP_METHOD", hashlib.sha256(f_.read().split(b"# ---- six " + b"channels")[0]).hexdigest())      # what comes after that only sorts the light
T_LAMPS = time.time()
LUM = lambda c: float(np.dot(c, Y))
GROUPS = ["Always"] + sorted(LIT)                  # number 0: what shines by itself, such as flames and the small light of a freezer
NG = len(GROUPS)
if NG > 40:
    sys.exit("The viewer knows 40 groups of lamps at most.")
TINT = np.ones((NG, 3))
for i_, g_ in enumerate(GROUPS[1:], 1):
    c_ = sum(np.array(o.data.color) * o.data.energy for o in LIT[g_])
    TINT[i_] = c_ / c_.max()
GLOW_COLOUR = {k: tuple(v[1:]) for k, v in CFG["lamps"].get("glow", {}).items() if isinstance(v, list)}
GLOW = {k: v[0] if isinstance(v, list) else v for k, v in CFG["lamps"].get("glow", {}).items()}      # material -> how brightly it shines when its lamp is on; only on things with the property

# ---- the scene in grey, without daylight, and lamp glass lets light through
base_name = lambda m: re.sub(r"\.\d{3}$", "", m.name)[2:]
for o in S.collection.objects:
    for s_ in o.material_slots if o.type == "MESH" else ():
        m_ = s_.material
        if not m_ or not m_.name.startswith("B_") or m_.get("grey"):
            continue
        m_["grey"] = True
        nt, b = m_.node_tree, principled(m_)
        b.inputs["Emission Strength"].default_value = 0
        k_ = b.inputs["Base Color"]
        if k_.links:
            from_, bw = k_.links[0].from_socket, nt.nodes.new("ShaderNodeRGBToBW")
            nt.links.new(from_, bw.inputs[0])
            nt.links.new(bw.outputs[0], k_)
        else:
            k_.default_value = (*[LUM(k_.default_value[:3])] * 3, 1)
        if base_name(m_) in GLOW and base_name(m_) not in CFG["lamps"].get("solid_glow", []):
            tr = nt.nodes.new("ShaderNodeBsdfTransparent")
            nt.links.new(tr.outputs[0], next(x for x in nt.nodes if x.type == "OUTPUT_MATERIAL").inputs[0])
S.world = bpy.data.worlds.new("_night")
S.world.use_nodes = True
next(n for n in S.world.node_tree.nodes if n.type == "BACKGROUND").inputs[1].default_value = 0
for o in bpy.data.objects:
    if o.type == "LIGHT":
        o.hide_render = True
SAVED = {o.name: (tuple(o.data.color), o.data.energy) for g in LIT.values() for o in g}
for g in LIT.values():
    for o in g:
        if o.data.users > 1:
            o.data = o.data.copy()
        o.hide_viewport = False
bpy.context.view_layer.update()
FAINT = 1.2e-3                                     # darker than this nobody sees it, not even with eyes used to the dark
DIM = 5e-3                                         # a whole surface that gets less than this from a lamp goes without
TRIPLES = [list(range(i, min(i + 3, NG))) for i in range(1, NG, 3)]
S.cycles.samples = min(SPP, CFG["lamps"].get("samples", 256))


def only(three):
    for g in LIT.values():
        for o in g:
            o.hide_render = True
    for k, g in enumerate(three):
        for o in LIT[GROUPS[g]]:
            c, e = SAVED[o.name]
            o.data.color = [float(k == j) for j in range(3)]
            o.data.energy = e * LUM(c) / LUM(TINT[g])
            o.hide_render = False


# ---- large faces: one grey map for every group
def grey_map(o, im, size, know):
    def lit_():
        a = np.empty(size * size * 4, np.float32)
        im.pixels.foreach_set(np.zeros_like(a))
        bake(o, "IMAGE_TEXTURES")
        im.pixels.foreach_get(a)
        a = a.reshape(size, size, 4)[..., :3].copy()
        if a.max() < 2e-3:
            return (np.zeros((1, 1, 3), np.float16),)
        core, wide = know()
        each = np.repeat(a.max(-1, keepdims=True), 3, -1)
        blind = unseen(each, core, o, size)
        lend(a, core, blind)
        try:
            a = apart(a, core, wide)
        except SystemExit:                         # a map that is nearly black has too little for the denoiser to hold on to
            say("    left as it is: almost no light in this one")
            a = fill_gaps(a)
        a = quieter(a)
        return (np.stack([calm(np.repeat(a[..., k:k + 1], 3, -1), wide=wide)[..., 0] if a[..., k].max() > 2e-3 else np.zeros((size, size), np.float32) for k in range(3)], -1).astype(np.float16),)
    return lightstore.keep(STORE, lightstore.key(S, o, LAMP_METHOD, "map", size), lit_)[0]


NIGHT = {}                                         # name of a light map -> number of a group -> its grey map
for name, size, o, im, names in LMO:
    show(layout=0)
    NIGHT[name], kept_ = {}, []
    know = lambda: kept_[0] if kept_ else (kept_.append(islands(o, size)), kept_[0])[1]
    for three in TRIPLES:
        only(three)
        a = grey_map(o, im, size, know) if BAKE else np.zeros((1, 1, 3), np.float16)
        for k, g in enumerate(three):
            if len(a) > 1 and a[..., k].max() > 4e-3:
                NIGHT[name][g] = a[..., k].astype(np.float32)
    say(f"  lamps: light map {name} sees {len(NIGHT[name])} groups, {time.time() - T_LAMPS:.0f} s")


# ---- small things: every group at every point
def grey_points(o):
    out = np.zeros((len(o.data.vertices), NG), np.float32)
    if BAKE:
        for three in TRIPLES:
            only(three)

            def lit_():
                bake(o, "VERTEX_COLORS")
                a = np.empty(len(o.data.vertices) * 4, np.float32)
                o.data.color_attributes["light"].data.foreach_get("color", a)
                return (a.reshape(-1, 4)[:, :3],)
            out[:, three] = lightstore.keep(STORE, lightstore.key(S, o, LAMP_METHOD, "points"), lit_)[0][:, :len(three)]
    return out


def evened(L, V, T, home=-1, group=None, rounds=3, k=.35):
    L = uncover(L, V, T, home)
    same = joined(V, T, group)
    for g in range(1, NG):
        if L[:, g].max() > 2e-3:
            L[:, g] = even_out(np.repeat(L[:, g:g + 1], 3, 1), T, rounds, k, same)[:, 0]
    return L


def shining(items_, n):
    """Which points belong to lamp glass: the group and the strength, 0 elsewhere."""
    g_, s_, at = np.zeros(n, int), np.zeros(n, np.float32), 0
    for it in items_:
        name = it.ob.get("lamp") if it.ob else None
        for k, m in enumerate(it.mats):
            if name and m.name in GLOW:
                if it.lm:
                    sys.exit(f"{it.name} shines and is so large that it lies in a light map: name it under by_points in models.json")
                q = at + np.unique(it.T[np.minimum(it.MI, len(it.mats) - 1) == k])
                g_[q], s_[q] = GROUPS.index(name), GLOW[m.name]
        at += len(it.V)
    return g_, s_


def most_of(L, V, T, glow_):
    """For every part the eight groups that light it most: their numbers and their light, as the viewer takes them."""
    p, n = parts_of(V, T), len(V)
    pv = np.zeros(n, int)
    pv[T.ravel()] = np.repeat(p, 3)
    N = p.max() + 1
    score = np.zeros((N, max(NG, 8)), np.float32)
    for g in range(1, NG):
        score[:, g] = np.bincount(pv, L[:, g], N) / np.maximum(np.bincount(pv, minlength=N), 1)
        m = np.zeros(N)
        np.maximum.at(m, pv, L[:, g])
        score[:, g] += .3 * m
    gg, gs = glow_
    np.add.at(score, (pv[gs > 0], gg[gs > 0]), 1e3)
    ids = np.argsort(-score, 1)[:, :8]
    ids[np.take_along_axis(score, ids, 1) < FAINT] = 0
    ids = ids[pv]
    val = np.take_along_axis(L if NG >= 8 else np.pad(L, ((0, 0), (0, 8 - NG))), ids, 1) * (ids > 0)
    for k in range(8):
        q = (gs > 0) & (ids[:, k] == gg)
        val[q, k] = gs[q]
    return np.sqrt(np.clip(val / RANGE, 0, 1)), ids


NIGHTS = [collections.defaultdict(lambda: [0.0, 0.0]) for _ in range(NG)]      # the same grid as measure() in stage2.py, for every group


def night_measure(P, L):
    ar = np.linalg.norm(np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), axis=1) / 2
    c = np.floor(P.mean(1) / (1, 1, 1.3)).astype(int)
    for g in range(1, NG):
        for i in np.flatnonzero((L[:, g] > .006) & (ar > 1e-5)):
            q = NIGHTS[g][tuple(c[i])]
            q[0] += ar[i] * math.sqrt(L[i, g])
            q[1] += ar[i]


show(layout=0)
for c in VCS:
    V, T, U, M, names = c["a"]
    L = grey_points(c["o"])
    if c["open"].any():                            # cloth and other thin sheets: the lighter side, as by day
        VB = solid_mesh("VC_back", V, T[:, ::-1], U[:, ::-1], M, [s.material for s in c["o"].material_slots])
        VB.data.color_attributes.new("light", "FLOAT_COLOR", "POINT")
        c["o"].hide_render = True
        L = np.where(c["open"][:, None], np.maximum(L, grey_points(VB)), L)
        VB.hide_render, c["o"].hide_render = True, False
    L = evened(L, V, T, c["home"])
    night_measure(V[T], L[T].mean(1))
    c["NL"] = most_of(L, V, T, shining([i for i in vc if i.layout == c["home"]], len(V)))
say(f"  lamps: small things, {time.time() - T_LAMPS:.0f} s")
DNL = []
show(doors=True, layout=0)
for o, a, lf, *_ in DO:
    best = np.zeros((len(lf), NG), np.float32)
    for pose in (0, STEPS - 1):
        for o2, a2, lf2, *_ in DO:                 # all doors together, shut and open: the better of both
            M_ = np.einsum("nij,njk->nik", PATH[:, pose], np.linalg.inv(LEAF_REST))[lf2]
            o2.data.vertices.foreach_set("co", ((np.einsum("nij,nj->ni", M_[:, :3, :3], a2[0] / UNIT) + M_[:, :3, 3]) * UNIT).astype(np.float32).ravel())
            o2.data.update()
        best = np.maximum(best, grey_points(o))
    DNL.append(most_of(evened(best, a[0], a[1], HOME[o.name], lf, 6, .8), a[0], a[1], (np.zeros(len(lf), int), np.zeros(len(lf)))))
for o, a, *_ in DO:
    o.data.vertices.foreach_set("co", a[0].astype(np.float32).ravel())
    o.data.update()
show(doors=False, layout=0)
say(f"  lamps: doors, {time.time() - T_LAMPS:.0f} s")
if cards:
    PNL = grey_points(PO).reshape(-1, 3, NG).mean(1)

# ---- six channels would be too few. Every group lights only some corners of a light map. Those are cut out as blocks and packed, grey, three in one place: red, green, blue
BLOCK, ATLAS = 64, 2048
LAMP_MAPS, packed, scale_ = {}, [], []              # packed: picture of a block, group, number of the light map, place in it
bary = np.array([(1, 1, 1), (4, 1, 1), (1, 4, 1), (1, 1, 4)], float)
bary /= bary.sum(1, keepdims=True)
for name, size, o, im, names in LMO:
    if not NIGHT[name]:
        continue
    planar = name == "ground"                      # one even face: half as fine will do
    core, wide = islands(o, size)
    n = len(o.data.polygons)
    u, v, t = np.empty(n * 6, np.float32), np.empty(len(o.data.vertices) * 3, np.float32), np.empty(n * 3, np.int32)
    o.data.uv_layers["LM"].data.foreach_get("uv", u)
    o.data.vertices.foreach_get("co", v)
    o.data.loops.foreach_get("vertex_index", t)
    q = (np.einsum("kc,tcx->tkx", bary, u.reshape(-1, 3, 2)) * size).astype(int).clip(0, size - 1)
    E = np.zeros((n, NG), np.float32)
    top, k_map, count = 0.0, len(LAMP_MAPS), 0
    out_size = size // 2 if planar else size
    for g, a in sorted(NIGHT[name].items()):
        E[:, g] = a[q[..., 1], q[..., 0]].mean(1)
        seen_ = np.where(core >= 0, a, 0)
        best_ = np.zeros(core.max() + 1, np.float32)      # a surface that hardly gets any of this light goes without: an edge may only show where the surface ends
        np.maximum.at(best_, core[core >= 0], seen_[core >= 0])
        bright_ = np.append(best_ > DIM, False)
        seen_, a = np.where(bright_[core], seen_, 0), np.where(bright_[wide], a, 0)
        if planar:
            a, seen_ = (x.reshape(out_size, 2, out_size, 2).mean((1, 3)) for x in (a, seen_))
        a, seen_ = a[::-1], seen_[::-1]            # rows from the top, as in a picture
        m = out_size // BLOCK
        most = seen_.reshape(m, BLOCK, m, BLOCK).max((1, 3))
        by_, bx_ = np.nonzero(most > FAINT)
        if not len(by_):
            continue
        hi_ = float(np.clip(np.percentile(seen_[seen_ > FAINT], 99.8) * 1.3, .05, RANGE))
        scale_.append([k_map, g, round(hi_, 4)])
        top += hi_ * max(TINT[g])
        for y_, x_ in zip(by_, bx_):
            packed.append((np.clip(a[y_ * BLOCK:(y_ + 1) * BLOCK, x_ * BLOCK:(x_ + 1) * BLOCK] / hi_, 0, 1), g, k_map, int(y_) * m + int(x_)))
        count += len(by_)
    P = v.reshape(-1, 3)[t.reshape(-1, 3)]
    own_ = np.ones(n, bool) if OWN.get(name) is None else OWN[name]
    night_measure(P[own_], E[own_])
    sum_ = sum(NIGHT[name].values())
    LAMP_MAPS[name] = dict(number=k_map, size=out_size, range=round(float(np.clip(np.percentile(sum_[core >= 0], 99.8) * 1.4, .5, RANGE)), 3))
    say(f"  lamps: {name}: {len(NIGHT[name])} groups, {count} blocks of {(out_size // BLOCK) ** 2 * len(NIGHT[name])}")
M_ = ATLAS // BLOCK
ATLASES = []
blocks = []                                        # number of the light map, group, place there, place in the atlas (atlas, channel, block)
for i in range(0, len(packed), M_ * M_ * 3):
    a = np.zeros((ATLAS, ATLAS, 3), np.float32)
    for j, (pic, g, k, at) in enumerate(packed[i:i + M_ * M_ * 3]):
        c, (y_, x_) = j // (M_ * M_), divmod(j % (M_ * M_), M_)
        a[y_ * BLOCK:(y_ + 1) * BLOCK, x_ * BLOCK:(x_ + 1) * BLOCK, c] = pic
        blocks += [k, g, at, i + j]
    f_ = f"lamps_{len(ATLASES)}.png"
    store(os.path.join(OUT, f_), np.dstack([srgb(a[::-1]), np.ones((ATLAS, ATLAS))]), True)
    ATLASES.append(f_)
say(f"  lamps: {len(packed)} blocks in {len(ATLASES)} pictures")

# ---- what can be tapped: places on switches, and lamps themselves
TAPS = []
for it in solid:
    sw, g_ = (it.ob.get("switch"), it.ob.get("lamp")) if it.ob else (None, None)
    if not sw and not (g_ and any(m.name in GLOW for m in it.mats)):
        continue
    R3 = np.array(it.ob.matrix_world.to_3x3())
    s_ = R3 @ np.array(it.ob.get("along", (1, 0, 0)), float)
    s_ /= np.linalg.norm(s_)
    B = np.stack([s_, np.cross((0, 0, 1), s_), (0, 0, 1)])
    V = it.V if sw else it.V[np.unique(it.T[np.isin(np.minimum(it.MI, len(it.mats) - 1), [k for k, m in enumerate(it.mats) if m.name in GLOW])])]
    if not len(V):
        continue
    q = V @ B.T
    lo_, hi_ = q.min(0), q.max(0)
    if not sw and (hi_ - lo_).max() > 1.7:         # a string of lights across the terrace is no button
        continue
    names_ = sw.split("|") if sw else [g_]
    w_ = (hi_[0] - lo_[0]) / len(names_)
    for k, n_ in enumerate(names_):
        n_ = n_ or next(x for x in names_ if x)    # a place that works something else, such as sockets, does what its neighbour does
        a_, b_ = lo_.copy(), hi_.copy()
        a_[0], b_[0] = lo_[0] + k * w_, lo_[0] + (k + 1) * w_
        if n_ in GROUPS:
            c_ = (a_ + b_) / 2 @ B
            TAPS.append(dict(at=[round(float(x), 4) for x in c_], along=[round(float(x), 5) for x in s_[:2]], half=[round(float(x), 4) for x in (b_ - a_) / 2], lamp=GROUPS.index(n_), **({"switch": it.name.replace("Electric, ", "")} if sw else {})))
        else:
            sys.exit(f"{it.name} switches {n_}, but there is no such lamp")
tint_l = [LUM(c) for c in TINT]
OUT_LAMPS = dict(names=GROUPS, tint=[[round(float(x), 4) for x in c] for c in TINT], always=[0] + [GROUPS.index(g) for g in CFG["lamps"].get("always", [])], day=[GROUPS.index(g) for g in CFG["lamps"].get("day", [])],
                 evening=[i for i, g in enumerate(GROUPS) if i and g not in CFG["lamps"].get("evening_off", [])], follow={str(GROUPS.index(a)): GROUPS.index(b) for a, b in CFG["lamps"].get("follow", {}).items()}, taps=TAPS,
                 maps=[[m["size"], m["range"]] for m in LAMP_MAPS.values()], scale=scale_, blocks=blocks, block=BLOCK, atlas=ATLAS,
                 light=[sorted((*map(int, k), round(float(v[0] / v[1]) ** 2 * tint_l[i], 4)) for k, v in g.items() if v[1] > .05) for i, g in enumerate(NIGHTS)])
say(f"lamps: {NG - 1} groups, {sum('switch' in t for t in TAPS)} places on switches, {time.time() - T_LAMPS:.0f} s")
