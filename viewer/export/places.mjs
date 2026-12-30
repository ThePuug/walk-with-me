// The places to walk through live in a folder of their own: the one named in PLACES, else places/ beside viewer/, else the demo.
// models.json   for each place: the .blend, how it is built and exported, and under "page" what the page shows.
//               Or the name of a folder in here that has a models.json, viewpoints.json and baked/ of its own, such as a submodule
// viewpoints.json   what "Go to..." offers
// site.json   optional: title of the page, Firebase project and site, public address, old addresses that moved
// baked/   the finished models with their light. They are committed: calculating them takes a graphics card, using them does not.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const viewer = path.dirname(path.dirname(fileURLToPath(import.meta.url))), repo = path.dirname(viewer);
const read = (f, none, from = dir) => (existsSync(path.join(from, f)) ? JSON.parse(readFileSync(path.join(from, f), "utf8")) : none);
export const dir = path.resolve(process.env.PLACES ?? (existsSync(path.join(repo, "places", "models.json")) ? path.join(repo, "places") : path.join(repo, "demo")));
if (!existsSync(path.join(dir, "models.json"))) throw new Error(`There is no models.json in ${dir}.`);
export const only = process.env.ONLY || null;      // a page with this one place and nothing else
const listed = read("models.json");
/** The folder a place lives in: this one, or the one that models.json names for it. */
export const home = (k) => (typeof listed[k] === "string" ? path.join(dir, listed[k]) : dir);
const found = Object.keys(listed).map((k) => [k, home(k) === dir ? listed[k] : read("models.json", {}, home(k))[k]]);
const all = Object.fromEntries(found.filter(([, m]) => m));
/** Places whose folder is empty here, such as a submodule that was not fetched. The others work without them; check:baked, and so CI, does not let that pass. */
export const missing = found.filter(([, m]) => !m).map(([k]) => k);
if (only && !all[only]) throw new Error(`There is no place called ${only} in ${dir}.`);
export const models = only ? { [only]: all[only] } : all;
export const viewpoints = { ...read("viewpoints.json", {}) };
for (const k of Object.keys(all)) if (home(k) !== dir) viewpoints[k] = read("viewpoints.json", {}, home(k))[k];
export const baked = (k) => path.join(home(k), "baked"), glb = (k) => path.join(baked(k), `${k}.glb`), report = (k) => path.join(baked(k), `${k}.report.json`);
export const site = { title: "Walk through", moved: {}, ...read("site.json", {}) };

/** Where an input lies: in the folder of the place, or, if that is a folder of its own, beside it, for what several places share. */
function find(k, input) {
  const at = (home(k) === dir ? [dir] : [home(k), path.dirname(home(k))]).map((d) => path.join(d, input)).find(existsSync);
  if (!at) throw new Error(`"inputs" of ${k} names ${input}, which is not there.`);
  return at;
}

/** Files behind the "inputs" of a place, as [name, path]. As git sees them: what it ignores exists on one computer only and must not count, nor do guides.
 *  Git is asked in the folder of each input, because it does not look from one repo into a submodule. */
function sources(k, inputs, others = []) {
  const files = new Map(), name = (...p) => path.posix.normalize(p.join("/"));
  for (const input of inputs.length ? inputs : ["."]) {
    const at = find(k, input), folder = statSync(at).isDirectory(), cwd = folder ? at : path.dirname(at);
    const g = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder ? "." : path.basename(at)], { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
    if (g.status !== 0) throw new Error(`The places have to be in a git repo to tell whether baked/ is up to date. ${g.stderr ?? g.error}`);
    for (const f of g.stdout.split("\0").filter(Boolean)) files.set(folder ? name(input, f) : name(input), path.join(cwd, f));
  }
  return [...files].filter(([f, at]) => !f.endsWith(".md") && !others.some((o) => f.startsWith(o)) && existsSync(at)).sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Fingerprint of everything a model is made from: the files and folders under "inputs", its settings, the hook. Texts and viewpoints do not count. */
export function fingerprint(k) {
  const h = createHash("sha256"), { title: _t, page: _p, doors_at_least: _d, inputs = [], inputs_not = [], ...settings } = models[k], hook = "export_hook.py";
  h.update(JSON.stringify(settings));
  for (const [f, at] of sources(k, existsSync(path.join(home(k), hook)) ? [...inputs, hook] : inputs, inputs_not)) {
    const b = readFileSync(at), text = !b.subarray(0, 8000).includes(0);      // git's own rule. Line ends of text differ between computers
    h.update(f).update(text ? Buffer.from(b.toString("latin1").replaceAll("\r\n", "\n"), "latin1") : b);
  }
  return h.digest("hex").slice(0, 16);
}

/** Vite plugin: the list of places as a module. A place that was not exported yet is left out. */
export function placesPlugin() {
  const id = "virtual:places";
  return {
    name: "places",
    resolveId: (x) => (x === id ? `\0${id}` : null),
    load(x) {
      if (x !== `\0${id}`) return null;
      const ready = Object.keys(models).filter((k) => existsSync(glb(k)));
      for (const k of missing) this.warn(`${k} is left out, its folder is empty.`);
      for (const k of Object.keys(models)) if (!ready.includes(k)) this.warn(`${k} has not been exported yet: npm run models -- ${k}`);
      const at = (k, f, q = "") => JSON.stringify(path.join(baked(k), k + f).replaceAll("\\", "/") + q);
      const files = ready.map((k, i) => `import glb${i} from ${at(k, ".glb", "?url")};\nimport sky${i} from ${at(k, ".sky.webp", "?url")};\nimport { bytes as bytes${i} } from ${at(k, ".report.json")};`);
      const list = ready.map((k, i) => `{ id: ${JSON.stringify(k)}, title: ${JSON.stringify(models[k].title)}, places: ${JSON.stringify(viewpoints[k] ?? [])}, ...${JSON.stringify(models[k].page ?? { line: "" })}, url: glb${i}, sky: sky${i}, bytes: bytes${i} }`);
      return `${files.join("\n")}\nexport const models = [${list.join(",\n")}];\nexport const moved = ${JSON.stringify(only ? {} : site.moved)};\nexport const title = ${JSON.stringify(site.title)};\n`;
    },
  };
}
