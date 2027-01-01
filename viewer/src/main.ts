import { moved, title } from "virtual:places";
import { AgXToneMapping, Color, PerspectiveCamera, Raycaster, Scene, SRGBColorSpace, Vector2, WebGLRenderer } from "three";
import "./style.css";
import { Controls } from "./controls";
import { nearFor, ROOMY } from "./depth";
import { canFillScreen, fillsScreen, onFullscreenChange, opensAsApp, toggleFullscreen } from "./fullscreen";
import { inRoom, type LayoutRoom, MODELS, type ModelEntry } from "./models";
import { BODY, Player } from "./player";
import { loadWorld, type World } from "./world";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("view");
const screens = { menu: $("menu"), loading: $("loading"), error: $("error") };
const hud = $("hud"), hint = $("hint"), bar = $("bar"), percent = $("percent"), dot = $("aim");

const scene = new Scene();
scene.background = new Color(0.32, 0.47, 0.72);
const camera = new PerspectiveCamera(70, 1, 0.1, 900);
camera.rotation.order = "YXZ";
const controls = new Controls(canvas, $("stick"));
let renderer: WebGLRenderer | null = null;
let world: World | null = null, player: Player | null = null, current: ModelEntry | null = null;
let last = 0, frames = 0, fps = 0, fpsFrom = 0, run = 0, slow = 0;
/** Highest pixel ratio. Goes down by itself if the phone cannot keep up. */
let sharp = 2;

function show(name: keyof typeof screens | null): void {
  for (const [k, e] of Object.entries(screens)) e.hidden = k !== name;
  hud.hidden = name !== null;
  controls.enabled = name === null;
  if (name !== null) { controls.release(); if (document.pointerLockElement) document.exitPointerLock(); }
}

function fail(e: unknown): void {
  console.warn("viewer:", e);
  run++;                                             // whatever is still loading must not take over the screen again
  stop();
  const text = e instanceof Error ? e.message : "";
  $("why").textContent = !navigator.onLine ? "There is no internet connection."
    : /WebGL/i.test(text) ? "This browser cannot show 3D graphics (WebGL is missing or switched off)."
    : /memory/i.test(text) ? "The graphics memory ran out. Close other tabs and try again." : "The model could not be loaded.";
  show("error");
}

function resize(): void {
  if (!renderer) return;
  const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, sharp));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // about 70 degrees across the longer side of a phone, never wider than 85 upright
  camera.fov = w > h ? 62 : 78;
  camera.updateProjectionMatrix();
}

function setup(): WebGLRenderer {
  const r = new WebGLRenderer({ canvas, antialias: (devicePixelRatio || 1) < 2.5, powerPreference: "high-performance" });
  r.outputColorSpace = SRGBColorSpace;
  r.toneMapping = AgXToneMapping;
  r.info.autoReset = false;                          // counts the mirrors as well
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); fail(new Error("The graphics memory ran out.")); });
  return r;
}

/** Doors, switches and lamps: a tap, a click or the key E works what it points at. */
const pointer = new Raycaster(), onScreen = new Vector2();
function handAt(at: { x: number; y: number } | null): (() => void) | null {
  if (!world) return null;
  const r = canvas.getBoundingClientRect();
  onScreen.set(at ? ((at.x - r.left) / r.width) * 2 - 1 : 0, at ? 1 - ((at.y - r.top) / r.height) * 2 : 0);
  camera.updateMatrixWorld();
  pointer.setFromCamera(onScreen, camera);
  const w = world, lamp = w.lamps?.aim(pointer.ray, w.bvh, w.doors.hides(pointer.ray));
  if (lamp) return () => { w.lamps!.toggle(lamp.lamp); w.relight(renderer!); };
  const d = w.doors.aim(pointer.ray, w.bvh);
  return d && (() => w.doors.toggle(d));
}
controls.onTap = (at) => handAt(at)?.();

const night = $<HTMLButtonElement>("night");
/** Day and evening. The eyes of the visitor get used to it as they do to a dark room. */
function setEvening(on: boolean): void {
  if (!world?.lamps) return;
  world.lamps.set(on);
  world.relight(renderer!);
  night.setAttribute("aria-pressed", String(on));
  night.title = on ? "Show it by day" : "Show it in the evening";
  night.lastElementChild!.textContent = on ? "Day" : "Evening";
}
night.onclick = () => { setEvening(!world?.lamps?.evening); night.blur(); };

const swapper = $<HTMLButtonElement>("layout");
/** The room with two layouts that you are in. */
const roomHere = (): LayoutRoom | undefined => player ? current?.layouts?.find((l) => inRoom(l, player!.feet.x, -player!.feet.z, player!.feet.y)) : undefined;
/** The button that shows the other layout is there while you are in a room that has two. */
function offerLayout(): void {
  const here = roomHere();
  if (swapper.hidden !== !here) swapper.hidden = !here;
  const text = here && world ? here.see[world.layout ? 0 : 1] : "";
  if (here && swapper.firstElementChild!.textContent !== text) swapper.firstElementChild!.textContent = text;
}
let fading = 0;
/** Shows another layout where the person stands; if a cupboard stands there now, they step aside. */
function layOut(k: number): void {
  clearTimeout(fading);
  canvas.classList.remove("away");
  if (!world || !player || k === world.layout) return;
  world.setLayout(k);
  player.bvh = world.bvh;
  player.settle(world.walls);
  if (current) listPlaces(current);
}
/** The picture fades out and in again: a room that changes from one moment to the next looks like a fault. */
function swap(): void {
  if (!world || canvas.classList.contains("away")) return;
  const next = world.layout ? 0 : 1;
  canvas.classList.add("away");
  fading = window.setTimeout(() => layOut(next), 170);
}
swapper.onclick = () => { swap(); swapper.blur(); };
let aimed = 0;

const wanted = (light: number): number => Math.min(5, Math.max(0.6, 0.98 / Math.pow(Math.max(light, 0.01), 0.56))) * ((roomHere()?.bright ?? current?.bright)?.[world?.layout ?? 0] ?? 1);

function frame(now: number): void {
  if (!renderer || !world || !player) return;
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const w = controls.wish, s = Math.sin(controls.yaw), c = Math.cos(controls.yaw);
  const person = player;
  world.doors.update(dt, (b) => person.clear(b));
  player.update(dt, { x: w.x * c - w.y * s, z: -w.x * s - w.y * c });
  camera.position.set(player.feet.x, player.viewY + BODY.eye, player.feet.z);
  camera.rotation.set(controls.pitch, controls.yaw, 0);
  if (world.baked) {                                  // eyes get used to the light within a second or so
    const e = wanted(world.lightAt(camera.position));
    renderer.toneMappingExposure += (e - renderer.toneMappingExposure) * (1 - Math.exp(-dt * 2.2));
  }
  const caught = document.pointerLockElement === canvas;
  if (dot.hidden === caught) dot.hidden = !caught;
  if (caught && now - aimed > 90) { aimed = now; dot.classList.toggle("door", handAt(null) !== null); }
  offerLayout();
  renderer.info.reset();
  const near = nearFor(world.doors.distance(camera.position, player.clearance(camera.position, ROOMY + 0.1)))      // open doors too: one can stand close to them;
  if (Math.abs(near / camera.near - 1) > 0.03) { camera.near = near; camera.updateProjectionMatrix(); }
  world.catchUp(renderer);
  world.mirrors.draw(renderer, scene, camera);
  renderer.render(scene, camera);
  if (++frames && now - fpsFrom > 1000) { fps = (frames * 1000) / (now - fpsFrom);
    frames = 0;
    fpsFrom = now;
    slow = fps < 28 ? slow + 1 : 0;
    if (slow >= 3) { slow = 0; if (!world.mirrors.shown) world.mirrors.restore(); if (!world.mirrors.ease() && sharp > 1) { sharp = Math.max(1, sharp - 0.35); resize(); } }
  }
}

function start(): void {
  if (!renderer || !world || document.hidden || !screens.menu.hidden) return;
  last = fpsFrom = performance.now();
  frames = 0;
  renderer.setAnimationLoop(frame);
}

function stop(): void { renderer?.setAnimationLoop(null); }

function reset(): void {
  if (!player || !world) return;
  player.reset();
  controls.yaw = world.yaw;
  controls.pitch = 0;
}

/** Stands somewhere else at once, with eyes already used to the light there. */
function go(at: number[], yaw: number, pitch: number): void {
  if (!player || !world || !renderer) return;
  player.place(at[0]!, at[2]!, -at[1]!);
  controls.yaw = (yaw * Math.PI) / 180;
  controls.pitch = (pitch * Math.PI) / 180;
  camera.position.set(player.feet.x, player.viewY + BODY.eye, player.feet.z);
  if (world.baked) renderer.toneMappingExposure = wanted(world.lightAt(camera.position));
}

const places = $<HTMLSelectElement>("places");
/** Fills the list with the places there are in the layout that is shown. */
function listPlaces(m: ModelEntry): void {
  const option = (text: string, value: string): HTMLOptionElement => { const o = new Option(text, value); return o; };
  const title = option("Go to…", "");
  title.disabled = title.hidden = true;
  places.replaceChildren(title, option("Start", "start"), ...m.places.flatMap((g, i) => {
    const e = document.createElement("optgroup");
    e.label = g.group;
    e.append(...g.places.flatMap((p, k) => (p.layout === undefined || p.layout === (world?.layout ?? 0) ? [option(p.name, `${i}.${k}`)] : [])));
    return e.childElementCount ? [e] : [];
  }));
  places.value = "";
}
places.onchange = () => {
  const [i, k] = places.value.split(".").map(Number), p = current?.places[i ?? -1]?.places[k ?? -1];
  if (places.value === "start") reset();
  else if (p) { if (p.layout !== undefined) layOut(p.layout); go(p.at, p.yaw, p.pitch); }      // a switch that has just begun is called off: the place belongs to what is still shown
  places.value = "";                                 // so the same place can be chosen again after walking away
  places.blur();                                     // or the walking keys would go to the list
  hint.hidden = true;
};
const listOpen = (): boolean => { try { return places.matches(":open"); } catch { return false; } };
// Closed without choosing, the list keeps the focus, and browsers let letters and arrows pick an entry: W would jump to another room.
places.addEventListener("keydown", (e) => {
  const picks = (e.key.length === 1 && e.key !== " ") || (e.key.startsWith("Arrow") && !e.altKey);
  if (!picks || e.ctrlKey || e.metaKey || listOpen()) return;
  e.preventDefault();
  places.blur();                                     // the key goes on to walking, F or G
});
// an open list swallows the release of a key, so nobody may still be walking when it opens
for (const e of ["focus", "pointerdown"]) places.addEventListener(e, () => controls.release());

/** Loads the page anew at the same address, with the layout and the spot it may name. That also fetches the current list of files, in case a newer version was published meanwhile. */
const again = (): void => location.assign(location.search || location.pathname);

/** Seconds without any news: a dead connection, or a decoder that gave up without saying so. */
const PATIENCE = 45;

async function open(m: ModelEntry): Promise<void> {
  // graphics that were lost do not come back in the same page
  if (renderer?.getContext().isContextLost()) { again(); return; }
  const me = ++run;
  let idle = 0, watch = 0;
  stop();
  current = m;
  $("loading-title").textContent = m.title;
  bar.style.transform = "scaleX(0)";
  percent.textContent = "0 %";
  show("loading");
  try {
    renderer ??= setup();
    world?.dispose();
    world = player = null;
    // counts seconds on screen, not clock time: phones freeze pages in the background
    const stuck = new Promise<never>((_, no) => { watch = window.setInterval(() => { idle = document.hidden ? 0 : idle + 1; if (idle > PATIENCE) no(new Error("Loading stalled.")); }, 1000); });
    const loading = loadWorld(m.url, m.sky, m.bytes, renderer, scene, (f) => {
      if (me !== run) return;
      idle = 0;
      bar.style.transform = `scaleX(${f})`;
      bar.parentElement!.setAttribute("aria-valuenow", String(Math.round(f * 100)));
      percent.textContent = f >= 1 ? "Getting ready…" : `${Math.round(f * 100)} %`;
    }, m.reflect);
    // finished too late, after another choice or an error: throw it away
    loading.then((w) => { if (me !== run) w.dispose(); }, () => undefined);
    const w = await Promise.race([loading, stuck]);
    if (me !== run) return;
    world = w;
    night.hidden = !w.lamps;
    player = new Player(w.bvh, w.spawn, () => w.doors.solid());
    reset();
    // ?at=x,y,z,yaw,pitch opens a certain spot (metres as in Blender, degrees)
    const asked = new URLSearchParams(location.search), at = (asked.get("at") ?? "").split(",").map(Number);
    layOut(Number(asked.get("layout") ?? 0));          // ?layout=1 starts with the second one
    setEvening(asked.get("evening") === "1");
    const lit = asked.get("lamps")?.split(",");         // &lamps=Table,Stairs: only these are on
    if (lit && w.lamps) { for (const [i, n] of w.lamps.info.names.entries()) if (w.lamps.on[i] !== lit.includes(n)) w.lamps.toggle(i); w.relight(renderer!); }
    if (w.baked) renderer.toneMappingExposure = wanted(w.lightAt(camera.position.copy(player.feet)));
    if (at.length >= 4 && at.every(Number.isFinite)) go(at, at[3]!, at[4] ?? 0);
    listPlaces(m);
    resize();
    w.mirrors.prepare(renderer, scene, camera);
    document.title = m.title;
    show(null);
    hint.textContent = howTo + (w.lamps ? ". Light switches and lamps work the same way" : "");
    hint.hidden = false;
    start();
  } catch (e) { if (me === run) fail(e); } finally { clearInterval(watch); }
}

function menu(): void {
  run++;
  stop();
  document.title = title;
  show("menu");
}

// a place that was renamed or became part of another one: old links still lead there
const now = moved[new URLSearchParams(location.search).get("model") ?? ""];
if (now) history.replaceState(history.state, "", now);
/** The address follows the screen, so the phone's back gesture leads to the menu and not out of the page. */
/** A page with a single model has no menu: it opens at once. */
const only = MODELS.length === 1 ? MODELS[0] : undefined;
const fromAddress = (): ModelEntry | undefined => only ?? MODELS.find((m) => m.id === new URLSearchParams(location.search).get("model"));
function choose(m: ModelEntry): void {
  history.pushState({ chosen: true }, "", `?model=${m.id}`);
  void open(m);
}
function leave(): void {
  if ((history.state as { chosen?: boolean } | null)?.chosen) history.back();
  else { history.replaceState(null, "", location.pathname); menu(); }
}
addEventListener("popstate", () => { const m = fromAddress(); if (m) void open(m); else menu(); });

const list = $("models");
for (const m of MODELS) {
  const b = document.createElement("button");
  b.className = "card";
  b.dataset.model = m.id;
  b.innerHTML = "<strong></strong><span></span><small></small>";
  b.children[0]!.textContent = m.title;
  b.children[1]!.textContent = m.line;
  b.children[2]!.textContent = `${Math.max(1, Math.round(m.bytes / 1e6))} MB`;
  b.onclick = () => choose(m);
  list.append(b);
}
$("reset").onclick = reset;
for (const id of ["back", "loading-back", "error-back"]) { $(id).onclick = leave; $(id).hidden = Boolean(only); }
$("retry").onclick = again;
controls.onFirstUse = () => { hint.hidden = true; };
const touch = matchMedia("(pointer: coarse)").matches;
const howTo = touch ? "Left thumb walks, right thumb looks around. Tap doors, cupboards and drawers to open and shut them"
  : "Walk with W A S D or the arrow keys. Click, then move the mouse to look around. A click or E opens and shuts doors, cupboards and drawers. G opens the list of places, F fills the screen, Esc frees the mouse";

const full = $("full");
// an installed app on a phone has no bars left to hide; a window on a computer still has
full.hidden = touch ? opensAsApp() : !canFillScreen();
function fill(): void {
  if (canFillScreen()) { toggleFullscreen().catch(() => undefined); return; }
  // iPhones only let a page fill the screen when it was put on the home screen
  hint.textContent = "On an iPhone: tap Share, then “Add to Home Screen”. Opened from there, this fills the whole screen.";
  hint.hidden = false;
}
full.onclick = () => { fill(); full.blur(); };
onFullscreenChange(() => {
  const on = fillsScreen();
  full.setAttribute("aria-pressed", String(on));
  full.setAttribute("aria-label", on ? "Leave full screen" : "Full screen");
  full.title = on ? "Leave full screen" : "Full screen";
  resize();
});
addEventListener("keydown", (e) => {
  if (hud.hidden || e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.activeElement instanceof HTMLSelectElement) return;
  if (e.code === "KeyF") fill();
  if (e.code === "KeyB" && !swapper.hidden) swap();
  if (e.code === "KeyN" && !night.hidden) setEvening(!world?.lamps?.evening);
  if (e.code === "KeyG") {                           // Esc would leave full screen as well, this only frees the mouse
    e.preventDefault();
    controls.release();
    if (document.pointerLockElement) document.exitPointerLock();
    places.focus();
    try { places.showPicker(); } catch { /* older browsers: the list has the focus, Space opens it */ }
  }
});
document.addEventListener("visibilitychange", () => (document.hidden ? (controls.release(), stop()) : start()));
addEventListener("resize", resize);
screen.orientation?.addEventListener?.("change", resize);

/** Read-only view for the browser tests and for looking at problems on a phone. */
Object.defineProperty(window, "viewer", { value: {
  get state() { return !screens.menu.hidden ? "menu" : !screens.loading.hidden ? "loading" : !screens.error.hidden ? "error" : "walking"; },
  get model() { return current?.id ?? null; },
  get feet() { return player ? player.feet.toArray() : null; },
  get grounded() { return player?.grounded ?? false; },
  get yaw() { return controls.yaw; },
  get pitch() { return controls.pitch; },
  get fps() { return fps; },
  get layout() { return world?.layout ?? 0; },
  get shown() { return world?.shown ?? null; },
  get doors() { return world?.doors.list.filter((d) => !d.gone).map((d) => ({ name: d.name, open: d.t, goal: d.goal })) ?? []; },
  get evening() { return world?.lamps?.evening ?? false; },
  get lamps() { return world?.lamps ? world.lamps.info.names.filter((_, i) => world!.lamps!.on[i]) : null; },
  get mirrors() { return world?.mirrors.shown ?? 0; },
  get exposure() { return renderer?.toneMappingExposure ?? 0; },
  get info() { return renderer ? { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures } : null; },
} });

const first = fromAddress();
if (first) void open(first); else menu();
