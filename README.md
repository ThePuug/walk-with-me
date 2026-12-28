# Walk with me

Walk through a room, a flat or a house in the browser, on a phone or a computer. The place is built in Blender. Its light is calculated once, with Cycles, and stored in the model, so the page runs smoothly on a phone and still looks like a render.

- Two thumbs, or keyboard and mouse. Doors, cupboards and drawers open with a tap, mirrors reflect, walls and furniture stand in the way.
- A place can have two layouts, such as a room as it is and as it is planned, or a room in two lights. One button switches.
- A static page of a few files. No server, no tracking, nothing loaded from elsewhere.

`demo/` is a small example: two rooms, a wardrobe with clothes, a mirror.

## Try it

Node 22.12 or newer. The demo comes with its light, so Blender is not needed to look at it.

```
cd viewer
npm ci
npm run dev
```

## What is where

| Path | What it is |
|---|---|
| `viewer/src/` | The page: three.js, walking and collision, doors, mirrors |
| `viewer/export/` | From a `.blend` to one finished file: geometry, light, packing. `make-models.mjs` runs it all |
| `helpers/lib.py` | Drawing helpers for Blender scripts: walls, windows, doors, cupboards, clothes, sofas, light |
| `demo/` | The example place |
| `docs/viewer.md` | How everything works, and every setting |
| `docs/adr/` | Why it is built this way |

## Your own places

Keep them in a folder or a repo of their own, private if you like, and name it in `PLACES`:

```
my-places/
  models.json        settings of each place: the .blend, how it is built, what the page shows
  viewpoints.json    what "Go to..." offers
  site.json          optional: title of the page, Firebase project
  baked/             the finished models, committed
```

`demo/` has exactly this shape. Then, on a computer with Blender 5.2 and a graphics card:

```
PLACES=../../my-places npm run models -- my-room --build
```

Commit `baked/`. CI can test and publish the page from there without Blender: `npm run check:baked` tells it whether a model is older than its scripts.
