"""Remembers calculated light and the pictures of materials, so that only what has changed is calculated again.

The key of an entry is everything that has a say in it: every mesh, lamp and material that is there while it is calculated, the sky,
the number of rays, the script that calculates it, and what is lit. If the planned office changes, the light of the rooms as they are
now has the same key as before and comes from here. Nothing is approximated: with one different point the key is another."""
import hashlib
import os
import shutil
import time
import zipfile

import bpy
import numpy as np

HOLD, LIMIT = 14, 4e9                              # days that an entry stays without being used, bytes altogether
_fixed, _mats, _files = {}, {}, {}
hits = misses = 0
LOOKS = {"name", "label", "width", "height", "width_hidden", "location", "location_absolute", "select", "hide", "mute_preview", "show_options", "show_preview", "show_texture", "use_custom_color", "color_tag", "is_active_output", "warning_propagation"}


def _get(col, what, n, kind):
    a = np.empty(n, kind)
    col.foreach_get(what, a)
    return a.tobytes()


def _val(x):
    if isinstance(x, str):
        return x
    try:
        return repr(tuple(round(float(v), 6) for v in x))
    except (TypeError, ValueError):
        return repr(round(x, 6) if isinstance(x, float) else x)


def _plain(o, leave=()):
    """All simple settings of a node, a modifier or a lamp."""
    return [f"{p.identifier}={_val(getattr(o, p.identifier))}" for p in o.bl_rna.properties if p.type in ("BOOLEAN", "INT", "FLOAT", "STRING", "ENUM") and not p.is_readonly and p.identifier not in leave]


def _image(im):
    if im.packed_file:
        return hashlib.sha256(im.packed_file.data).hexdigest()
    p = bpy.path.abspath(im.filepath) if im.filepath else ""
    if not (p and os.path.exists(p)):
        return f"empty {tuple(im.size)}"
    k = (p, os.path.getmtime(p), os.path.getsize(p))
    if k not in _files:
        with open(p, "rb") as f:
            _files[k] = hashlib.sha256(f.read()).hexdigest()
    return _files[k]


def _nodes(nt):
    h, no = [], {n.name: i for i, n in enumerate(sorted(nt.nodes, key=lambda n: (n.bl_idname, n.name)))}
    for n in sorted(nt.nodes, key=lambda n: no[n.name]):
        h += [n.bl_idname, *_plain(n, LOOKS)]
        h += [f"{i.identifier}={_val(i.default_value)}" for i in n.inputs if hasattr(i, "default_value") and not i.is_linked]
        h += [f"out {i.identifier}={_val(i.default_value)}" for i in n.outputs if hasattr(i, "default_value")]
        if getattr(n, "image", None):
            h += [_image(n.image), n.image.colorspace_settings.name, n.image.alpha_mode]
        if getattr(n, "color_ramp", None):
            h += [n.color_ramp.interpolation, n.color_ramp.color_mode, *(f"{_val(e.position)} {_val(e.color)}" for e in n.color_ramp.elements)]
        if getattr(n, "mapping", None) and hasattr(n.mapping, "curves"):
            h += [_val(p.location) + p.handle_type for c in n.mapping.curves for p in c.points]
        if getattr(n, "texture_mapping", None):
            h += [_val(n.texture_mapping.translation), _val(n.texture_mapping.rotation), _val(n.texture_mapping.scale)]
        if getattr(n, "node_tree", None):
            h.append(_nodes(n.node_tree))
    h += sorted(f"{no[l.from_node.name]}.{l.from_socket.identifier}>{no[l.to_node.name]}.{l.to_socket.identifier}" for l in nt.links)
    return "|".join(h)


def _material(m, known=True):
    if m is None:
        return ""
    if known and m.name in _mats:
        return _mats[m.name]
    k = hashlib.sha256(_nodes(m.node_tree).encode()).hexdigest() if m.node_tree else ""
    if known:
        _mats[m.name] = k
    return k


def _mesh(o, lit=False, known=True):
    """lit: it is the one the light is calculated for, so the layout of its light map counts as well. known: its faces and materials
    stay the same during one export, only the places of points change when doors are moved."""
    me, h = o.data, hashlib.sha256()
    if not known or me.name not in _fixed:
        f = hashlib.sha256(_get(me.loops, "vertex_index", len(me.loops), np.int32))
        f.update(_get(me.polygons, "material_index", len(me.polygons), np.int32))
        f.update(_get(me.polygons, "loop_start", len(me.polygons), np.int32))
        for u in me.uv_layers:
            if u.name != "LM":
                f.update(_get(u.data, "uv", len(me.loops) * 2, np.float32))
        for m in me.materials:
            f.update(_material(m, known).encode())
        for m in o.modifiers:
            f.update("|".join(_plain(m, {"show_expanded", "is_active"})).encode())
        if known:
            _fixed[me.name] = f.digest()
        h.update(f.digest())
    else:
        h.update(_fixed[me.name])
    h.update(_get(me.vertices, "co", len(me.vertices) * 3, np.float32))
    h.update(np.array(o.matrix_world, np.float32).tobytes())
    if lit and "LM" in me.uv_layers:
        h.update(_get(me.uv_layers["LM"].data, "uv", len(me.loops) * 2, np.float32))
    return h.hexdigest()


def _lamp(o):
    return "|".join(_plain(o.data, {"name"}) + [_val(o.data.color), hashlib.sha256(np.array(o.matrix_world, np.float32).tobytes()).hexdigest()])


def _settings(scene):
    c = scene.cycles
    return repr((scene.render.engine, c.samples, c.max_bounces, c.diffuse_bounces, c.transparent_max_bounces, c.sample_clamp_indirect, c.sample_clamp_direct, c.use_denoising, c.use_adaptive_sampling, bpy.app.version))


def key(scene, target, *more):
    there = []
    for o in scene.objects:
        if o.hide_render or o.type not in ("MESH", "LIGHT"):
            continue
        there.append(_mesh(o) if o.type == "MESH" else _lamp(o))
    h = hashlib.sha256("\n".join(sorted(there)).encode())
    h.update(_settings(scene).encode())
    h.update(_nodes(scene.world.node_tree).encode() if scene.world and scene.world.node_tree else b"")
    h.update(_mesh(target, True).encode())
    h.update(repr(more).encode())
    return h.hexdigest()[:40]


def picture_key(scene, *more):
    """For the small studio in which materials and plants are photographed: what stands there, and where the camera is."""
    bpy.context.view_layer.update()
    h, c = hashlib.sha256(_settings(scene).encode()), scene.camera
    for k in sorted(_mesh(o, known=False) if o.type == "MESH" else _lamp(o) for o in scene.objects if o.type in ("MESH", "LIGHT") and not o.hide_render):
        h.update(k.encode())
    if c.data.type == "PANO" and scene.world and scene.world.node_tree:            # the picture of the sky itself
        h.update(_nodes(scene.world.node_tree).encode())
    h.update(repr(([_val(v) for v in (c.location, c.rotation_euler, c.data.ortho_scale, c.data.clip_start, c.data.clip_end)], c.data.sensor_fit, more)).encode())
    return h.hexdigest()[:40]


def keep(folder, name, make):
    """The arrays that make() returns, from the store if they are there."""
    global hits, misses
    p = os.path.join(folder, name + ".npz")
    if os.path.exists(p):
        try:
            with np.load(p) as z:
                out = [z[k] for k in z.files]
            os.utime(p)
            hits += 1
            return out
        except (OSError, ValueError, EOFError, zipfile.BadZipFile):      # cut off while it was written
            pass
    out = make()
    misses += 1
    os.makedirs(folder, exist_ok=True)
    with open(p + ".part", "wb") as f:
        np.savez(f, *out)
    os.replace(p + ".part", p)
    return out


def keep_file(folder, name, path, make):
    """The same for a picture that make() writes to `path`. Blender notes the time in every picture, so only the kept one is always the same."""
    p = os.path.join(folder, name + ".png")
    if os.path.exists(p) and os.path.getsize(p):
        os.utime(p)
        shutil.copyfile(p, path)
        return
    make()
    os.makedirs(folder, exist_ok=True)
    shutil.copyfile(path, p + ".part")
    os.replace(p + ".part", p)


def tidy(folder):
    if not os.path.isdir(folder):
        return
    fs = sorted(((os.path.getmtime(p), os.path.getsize(p), p) for p in (os.path.join(folder, f) for f in os.listdir(folder))), reverse=True)
    total = 0
    for t, n, p in fs:
        total += n
        if total > LIMIT or time.time() - t > HOLD * 86400:
            try:
                os.remove(p)
            except OSError:                        # another export is reading it
                pass
