"""Builds demo.blend: two small rooms that show what a place can have. Everything is drawn here, nothing is downloaded.

blender --background --factory-startup --python demo/build_demo.py

Things that open (door, wardrobe, drawers) carry a property 'open'; the export finds them by it. "Sofa corner" and "Dining corner" stand in the
same spot: they are the two layouts one can switch between in the page, see "layouts" in models.json.
"""
import math
import os
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "helpers"))
from lib import *  # noqa: E402,F403

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
C = {n: collection(n, scene.collection) for n in ("Shell", "Furniture", "Sofa corner", "Dining corner", "Lamps")}


def use(name):
    Ctx.col = C[name]


M = dict(
    wall=flat("Wall, warm white", (.76, .73, .67), .8), green=flat("Wall, sage", (.33, .40, .30), .8), floor=flat("Floor, oak", (.42, .27, .15), .45), ceiling=flat("Ceiling", (.82, .81, .79), .9),
    frame=flat("Frames, anthracite", (.04, .043, .046), .4), glass=glass("Window glass"), door=flat("Door, oak", (.50, .33, .18), .5), steel=flat("Steel", (.6, .6, .6), .3, 1), front=flat("Wardrobe fronts", (.66, .63, .57), .5),
    inside=flat("Wardrobe inside", (.72, .69, .63), .6), wood=flat("Walnut", (.17, .085, .04), .4), cloth=flat("Cloth, blue", (.07, .13, .22), .9), linen=flat("Cloth, linen", (.62, .57, .48), .9), rust=flat("Cloth, rust", (.42, .12, .05), .9),
    mirror=flat("Mirror", (.9, .9, .9), .01, 1), rug=flat("Rug", (.45, .20, .14), .95), lamp=flat("Lamp, lit", (1, .82, .6), emit=3))

H, T, L, W1, W2 = 2.6, .15, 4.0, 5.0, 2.6           # ceiling, walls, depth of both rooms, widths of the large and the small one
D0, D1 = 1.55, 2.40                               # the door between them, along y
W0, W9 = 1.30, 3.60                               # the window, along x

# ---------------------------------------------------------------- shell
use("Shell")
box("Floor", -T, W1 + T + W2 + T, -T, L + T, -.10, 0, M["floor"])
box("Ceiling", -T, W1 + T + W2 + T, -T, L + T, H, H + .10, M["ceiling"])
wall_x("South wall", -T, T, rect(-T, W1 + T + W2 + T, 0, H), [rect(W0, W9, .85, 2.25)], M["wall"])
wall_x("North wall", L, T, rect(-T, W1 + T + W2 + T, 0, H), [], M["wall"])
wall_y("West wall", -T, T, rect(0, L, 0, H), [], M["green"])
wall_y("Wall between the rooms", W1, T, [(0, 0), (D0, 0), (D0, 2.05), (D1, 2.05), (D1, 0), (L, 0), (L, H), (0, H)], [], M["wall"])
wall_y("East wall", W1 + T + W2, T, rect(0, L, 0, H), [rect(1.4, 2.6, .85, 2.25)], M["wall"])
window("South window", "x", -T, T, W0, W9, .85, 2.25, M["frame"], M["glass"], nx=2)
window("East window", "y", W1 + T + W2, T, 1.4, 2.6, .85, 2.25, M["frame"], M["glass"])
boxes("Door frame", [(W1 - .012, W1 + T + .012, D0 - .02, D0 + .02, 0, 2.05), (W1 - .012, W1 + T + .012, D1 - .02, D1 + .02, 0, 2.05), (W1 - .012, W1 + T + .012, D0 + .02, D1 - .02, 2.01, 2.05)], M["door"])
with swing("Door", "W", W1 - .012, D0 + .023, D1 - .023, 1):
    box("Door leaf", W1 - .012, W1 + .028, D0 + .023, D1 - .023, .006, 2.007, M["door"], bevel=.002)
    for s_ in (-1, 1):
        x_ = W1 - .012 if s_ < 0 else W1 + .028
        boxes("Door handle", [(x_, x_ + s_ * .05, D0 + .075, D0 + .093, 1.041, 1.059), (x_ + s_ * .036, x_ + s_ * .052, D0 + .075, D0 + .20, 1.041, 1.059)], M["steel"])

# ---------------------------------------------------------------- furniture
use("Furniture")
Ctx.floors = (0.0,)
cabinets("Wardrobe", .02, 1.82, L - .60, L - .01, .08, 2.30, "S", 4, M["inside"], M["front"], M["frame"], inside=(M["cloth"], M["linen"], M["rust"]))
cabinets("Chest", W1 + T + .30, W1 + T + 1.50, L - .47, L - .01, .08, .83, "S", 1, M["wood"], M["wood"], M["steel"], rows=3)
box("Mirror over the chest frame", W1 + T + .45, W1 + T + 1.35, L - .030, L - .002, 1.05, 1.95, M["wood"], bevel=.004)
box("Mirror over the chest", W1 + T + .49, W1 + T + 1.31, L - .034, L - .030, 1.09, 1.91, M["mirror"])
box("Rug", 1.9, 4.3, .7, 2.7, .001, .012, M["rug"], bevel=.003)

use("Sofa corner")
sofa("Sofa", 3.0, 2.9, 0, 1.9, 0, M["cloth"], M["wood"], (M["rust"], M["linen"]))
box("Coffee table top", 2.55, 3.45, 1.35, 1.85, .37, .40, M["wood"], bevel=.004)
boxes("Coffee table legs", [(x, x + .04, y, y + .04, .012, .37) for x in (2.60, 3.36) for y in (1.40, 1.76)], M["wood"])

use("Dining corner")
box("Dining table top", 2.3, 3.8, 1.35, 2.15, .72, .75, M["wood"], bevel=.004)
boxes("Dining table legs", [(x, x + .06, y, y + .06, .012, .72) for x in (2.36, 3.68) for y in (1.41, 2.03)], M["wood"])
for i, (x, y, s_) in enumerate(((2.75, 1.10, -1), (3.35, 1.10, -1), (2.75, 2.40, 1), (3.35, 2.40, 1))):
    boxes(f"Chair {i + 1}", [(x - .21, x + .21, y - .21, y + .21, .43, .46), *[(x + a * .19 - .018, x + a * .19 + .018, y + b * .19 - .018, y + b * .19 + .018, .012, .43) for a in (-1, 1) for b in (-1, 1)], (x - .21, x + .21, y + s_ * .19, y + s_ * .21, .46, .90)], M["door"], bevel=.003)

# ---------------------------------------------------------------- light: a lamp in each room, the sun, the sky
use("Lamps")
for nm, x, y, watts in (("large room", 2.5, 2.0, 40), ("small room", W1 + T + W2 / 2, 1.8, 18)):
    cyl(f"Lamp, {nm}", .16, H - .05, H - .001, M["lamp"], (x, y), seg=40)
    o = light(f"Light, {nm}", "AREA", (x, y, H - .055), watts, (1, .86, .70), .30)
    o.visible_camera = o.visible_glossy = False
d = bpy.data.lights.new("Sun", "SUN")
d.energy, d.angle, d.color = 3.0, math.radians(.6), (1, .94, .84)
o = bpy.data.objects.new("Sun", d)
C["Lamps"].objects.link(o)
o.rotation_euler = (math.radians(52), 0, math.radians(-24))
w = scene.world = bpy.data.worlds.new("Sky")
w.use_nodes = True
b = next(n for n in w.node_tree.nodes if n.type == "BACKGROUND")
b.inputs[0].default_value, b.inputs[1].default_value = (.45, .62, .90, 1), 1.0

for o in bpy.data.collections["Dining corner"].objects:                # the .blend shows one layout; the export takes both
    o.hide_viewport = False
scene.render.engine = "CYCLES"
scene.view_settings.view_transform = "AgX"
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, "demo.blend"), compress=True)
print("DEMO OK", len(bpy.data.objects), "objects")
