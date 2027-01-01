# How it works, and every setting

## The folder with the places

`PLACES` names it; without it, `places/` in this repo counts if it exists, else `demo/`. `viewer/export/places.mjs` reads it.

| File | What is in it |
|---|---|
| `models.json` | One block for each place, see below. Or the name of a folder in here, `"my-house": "my-house"`, that has a `models.json`, `viewpoints.json`, `baked/` and, if needed, `export_hook.py` of its own: for places in repos of their own (submodules). If such a folder is empty the place is left out; only `check:baked` fails |
| `viewpoints.json` | For each place what “Go to…” offers, in groups. `at` is the floor below your feet in Blender's metres, `yaw` the direction (0 looks along +Y, positive turns left), `pitch` up or down in degrees, `layout` if a view belongs to one layout |
| `site.json` | Optional. `title` of the page; `project` (Firebase) and `site`, if it is not the main hosting site of that project; `url`, the public address; `moved`: old names of places and the address they have now |
| `export_hook.py` | Optional. Runs in the export before the materials are read, and may replace `redraw(o, me)`: for places with pictures or shapes that may not be published and need a stand-in |
| `baked/` | The finished models: `<place>.glb`, `.sky.webp`, `.report.json`. Commit them |
| `e2e/` | Optional. Browser tests of these places, run instead of the ones for the demo |

`ONLY=<place>` builds a page with one place and nothing else. A page with a single place has no menu.

## From Blender to the page

```
npm run models                          all places
npm run models -- my-room               one place
npm run models -- my-room --build       makes the .blend first, with the steps under "build"
npm run models -- my-room --samples 64  quick and grainy, to check a change
npm run check:baked                     is baked/ made from the files that are here?
npm run check:flicker -- my-room        does anything flicker in the finished model?
```

Blender opens the `.blend`, exports and quits without saving; the script compares the file before and after and stops if it changed. A graphics card that Cycles knows is needed for anything but patience.

- Modifiers are applied, sizes are metres.
- Dense objects are thinned out until the triangle budget is met: downloaded models first; what scripts draw keeps its shape up to `keep_below` triangles for each separate part.
- Every material becomes one colour picture of 2048 px or less. Procedural materials are baked.
- Lamps, sun and sky are baked into light maps (large faces) and vertex colours (everything else). Each light map has its own range, so that dim rooms keep fine steps.
- **Only what has changed is calculated again.** `viewer/raw/light` keeps finished light (`export/lightstore.py`), `viewer/raw/ktx` the compressed pictures. The key is everything that has a say in the light: every mesh, lamp and material that is there, the sky, the rays, the script `stage2.py`. Entries that nobody has used for 14 days are deleted.
- **So is the preparation.** `viewer/raw/thin` keeps large models thinned to web size, `viewer/raw/flat` how a light map is laid out: together they save some minutes in a big place. All folders below `viewer/raw` may be deleted at any time.
- **Stains on plain walls** have three causes that look alike. Too few rays: raise `samples`. Compression: light maps are packed without rate-distortion optimisation, which leaves squares. Points under a wall or a cupboard that catch a trace of light: the exporter finds them with a ray and fills them. To see the light as it was calculated, set `LIGHT_RAW` to a folder before the export and empty `viewer/raw/light`, or finished light is taken from there.
- **Thin edges**, like the edge of a table top, are narrower than a pixel of the light map. They get a strip of their own there (`thin_edges()` in `export/stage2.py`).
- **Joints** (`export/stitch.py`): where one piece ends in the middle of another's edge, the edge gets a point there, and all pieces are rounded on one common grid. Otherwise hairline cracks open between them.
- **One grid.** Points are stored in whole steps of one grid for the whole place, so that faces a few millimetres apart stay apart. Land that reaches far beyond the place goes into meshes of its own (`~far`) with coarser steps.
- Geometry is packed with meshopt, pictures with KTX2.

### Flicker

Two faces in the same place, or nearly, change places from one picture to the next (z-fighting). `npm run check:flicker` finds them in the finished `.glb`. It goes everywhere a visitor can walk, looks at every overlap of two materials from there, near and far, with doors shut and open, and reports those that are closer together than the depth buffer can tell apart from that distance: about 0.1 mm across a room, 1 mm from 25 m, 5 mm from 60 m. Every line names the place, the materials, the gap there is and the gap it needs. It ends with an error if it finds any. `--all` also lists overlaps within one material, `--json FILE` writes everything down.

## `models.json`

| Key | Meaning |
|---|---|
| `title`, `page` | What the page shows: name, `line` below it, and `layouts`: the texts of the button and the rooms (x0, y0, x1, y1) it shows in. In a house with several floors a room also has its heights: x0, y0, x1, y1, z0, z1. `bright`: how bright the picture is in each layout, compared with what eyes would get used to; it can also stand in one entry of `layouts` and then counts in that room only. `reflect`: x, y, z of the spot whose surroundings everything shiny reflects, for a start in front of something colourful |
| `blend`, `build` | The file, and the Blender arguments of each step that makes it |
| `inputs` | Files and folders the place is made from. `check:baked` compares them with what `baked/` was made from |
| `inputs_not` | Beginnings of file names in those folders that belong to another place, such as `assets/textures/house_`: a change in them does not make this one outdated |
| `samples` | Light rays per point, 256 if not given. Several small lamps in a dim room need more, or door frames get grainy |
| `collections` | Which collections are exported; `exclude`: objects to leave out, by the beginning of the name |
| `layouts` | Two sets of collections of which only one is there at a time. `layout_map`: size of the light map of each |
| `open`, `starts_open`, `bake_shut` | See doors |
| `stays` | Furniture that unfolds, like a sofa bed: in the way when open as well, light from both positions |
| `triangles` | The budget, shared by the whole place: raise it when the place grows. `keep_below`, `detail_at_least`, `more_detail`, `wire_sides`: see `export/export_glb.py` |
| `lightmaps` | Name, size in pixels, collections (`*` is the rest). `every_layout`: shared walls that get their light once for each layout. `coarse`: packed four times smaller, for places where stone or wood hides the loss |
| `by_points` | Parts, by a word in their name, that get their light at their corners instead of in the light map |
| `cards`, `slices` | Plants that become pictures on crossed cards. They may stand in one layout only |
| `ground`, `hills` | A terrain object, and invented hills with trees around it |
| `nocollide`, `solid` | Words in names: can be walked through, or not |
| `guards` | Boxes that nobody can enter although nothing is seen there, `[x0, y0, x1, y1, z0, z1]`: a fence round the land, a railing that is not drawn |
| `spawn` | Start point and direction |
| `lamps` | Lamps that can be switched, see Lamps and switches |
| `doors_at_least` | For the tests |

## Names the export understands

| Name in Blender | Meaning |
|---|---|
| Empty `spawn` | Start position, looking along its +Y. Without it, `spawn` in `models.json` |
| `nocollide_...` | Can be walked through |
| `collider_...` | Invisible collision shape. As soon as one exists, only these shapes and the ground stop you |

## Doors, cupboards and drawers

Anything that a property called `open` (0 shut, 1 open) moves can be opened with a tap, or with the key E for what is in the middle of the view. `swing`, `pull`, `tip`, `lift` and `opens` in `helpers/lib.py` set that up; draw the thing shut inside the `with` block. Shut doors stand in the way; open and moving ones do not.

- **What stands open at the start:** `open` in `models.json`, by the beginning of the name. Without an entry, the value in the `.blend` counts.
- **`bake_shut`:** doors that keep light out while the light is baked. They are baked as they stand at the start. All others are left out then, so that cupboards are not black inside and no shadow stays behind when a door moves away.
- **`starts_open`:** doors that stand open when the page loads, although their light is baked with them shut. Use it with `bake_shut` for doors between rooms: with `open` instead, the shadow of the open leaf would stay on the wall when somebody shuts the door.
- **Drawers behind a door** are found by themselves: they go in before the door shuts.
- **Something on a door that opens by itself**, like a blind: make it a child of the leaf.

## Light

Decide whether a place is shown by day or in the evening, and stick to it: a lamp that is on in one sunny room and off in the next looks like a mistake. Or let the visitor decide, see Lamps and switches. By day, the sky alone leaves rooms far darker than the eye would see them. An area lamp as large as the window, just inside it and hidden from the camera, evens that out.

Whatever glows and is at least eight times as long as wide gets a halo (`src/glow.ts`).

## Lamps and switches

With `lamps` in `models.json` a place gets a button for day and evening, and its light switches and lamps work with a tap or the key E. In the `.blend`:

- `lamp` = name of a group, as a property of light objects and of what glows when they are on. `hide_render` of these lights does not matter.
- `switch` = the groups a switch works, from left to right, `"Table|Island"`, as a property of its plate, with `along` = the direction from left to right in the axes of the plate. An empty name is a place that works no lamp.

| Key of `lamps` | Meaning |
|---|---|
| `glow` | Material and how brightly it shines when its lamp is on: `4`, or with a colour `[6, 1, 0.75, 0.16]`. It counts only on things with the property `lamp`, and lets light through while the lamps are calculated, unless it stands in `solid_glow` as well |
| `day` | Groups that are on by day: rooms without a window |
| `always`, `evening_off`, `follow` | Cannot be switched, such as a fire; off when the evening begins; goes on and off with another group |
| `samples` | Rays for each point, 256 if not given and never more than `samples` of the place |

Light adds up, so the daylight is calculated without these lamps and every group by itself (`export/lamps.py`). Evening is the daylight, dimmed and bluer: no second sky is calculated. Walls and floors get the groups as grey blocks, which `src/lampmaps.ts` adds up into one light map whenever something is switched, so a lamp costs nothing while you walk. Small things carry the eight groups that light them most. The villa with 31 groups grew by 40 %, from 19 to 27 MB. `&evening=1` and `&lamps=Table,Stairs` in the address show a certain state. Lamps and two layouts in one place were not tried.

## Mirrors

Any flat part with a material called `Mirror...` (metallic, roughness below 0.05) is a real mirror, also on a door. Up to three that you can see are drawn a second time from behind the glass. The others show a still picture taken while loading. If the phone falls below 28 pictures a second, reflections go first.

## Run and test

```
npm run dev              http://localhost:5173
npm test                 walking and collision, and a walk to every viewpoint
npm run build
npm run test:browser     phone size, upright and sideways
npm run verify           models up to date, tests, build, last gate: one line each
npm run sheet            one picture with every viewpoint that looks different from last time
```

`verify` takes places and `--flicker`, `--pictures`, `--browser` for the checks that take longer: `npm run verify -- demo --pictures`. What a check or an export says in full lies in `viewer/raw/log`, single pictures in `viewer/raw/pictures`.

`?model=<place>` opens a place directly. `&at=x,y,z,yaw,pitch` opens a certain spot, in Blender's metres and degrees, `&layout=1` the second layout.

## Publish

The page is a folder of static files, `viewer/dist/`; any web server will do. For Firebase Hosting, with `project` in `site.json`:

```
npm run deploy:preview          a preview link that works for 30 days
npm run deploy:only -- my-room  a page with one place, on a link of its own
npm run deploy:live             copies exactly that preview to the public page
npm run check:live              opens the public page like an Android phone and an iPhone and reports errors
```

`FIREBASE_ACCOUNT` names the Google account if the computer knows several. The upload refuses to run if anything but the finished page is in `dist/`.

### From CI

`.github/workflows/publish.yml` builds the page and publishes it with places from private repos.

- **Public page:** a merge into `main` of this repo publishes it, once all tests have passed. The submodule `places/` names the commit of the places it shows. So new places go live with a pull request here that moves the submodule on, and a change in the viewer goes live with its own. Guides alone publish nothing. To go back, revert the merge.
- **Preview link:** a push to any other branch here updates it, with the viewer of that branch and the places its submodule names. There is one link: the last push counts. To see places that no branch here names yet: `gh workflow run publish.yml -f places=BRANCH`.

```
git -C places fetch && git -C places switch --detach COMMIT
git add places && git commit -m "Places: ..."      # on a branch: the push shows it on the preview link, the merge puts it live
```

The submodule is private. Without access to it, clone without `--recurse-submodules`; everything here works with the demo.

The models in `baked/` carry their light, so no graphics card is needed.

This repo is public, and so are its logs and artifacts. Others may write to the places without being allowed to publish. The workflow therefore fetches the places silently and runs nothing that comes from there, not even their browser tests, passes the page on encrypted, and keeps everything it may use in the environment `page`, which only branches of this repo can enter, not pull requests from forks. Whoever may push here can publish, so give that right with care:

| In the environment | What it is |
|---|---|
| `PLACES_KEY` | Private half of a read-only deploy key of `<this repo>-places` |
| `VILLA_KEY`, `APARTMENT_KEY`, `MANSION_KEY` | The same for its submodules. A new one needs a key here and a line in `places.sh` and `publish.yml` |
| `PAGE_KEY` | Any long random text: locks the page between the jobs |
| `WIF_PROVIDER`, `WIF_SERVICE_ACCOUNT` (variables) | The way into Google, see below |
| `SITE` (variable) | `project/site` in Firebase. If `site.json` names another one, nothing is published |

Give the job access to Firebase with workload identity federation, not with a key: a pool that trusts `https://token.actions.githubusercontent.com`, a provider with a condition on `repository_id` (a name can be taken over, the number cannot), on `environment` and on `ref` (`assertion.ref.startsWith('refs/heads/')`), and a service account that has nothing but the role `roles/firebasehosting.admin`. In the job, `permissions: id-token: write` and `google-github-actions/auth`; the Firebase tools find the credentials by themselves. Only the jobs that publish need that permission.
