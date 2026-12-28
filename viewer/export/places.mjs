// The places to walk through live in a folder of their own: the one named in PLACES, else places/ beside viewer/, else the demo.
// models.json   for each place: the .blend, how it is built and exported, and under "page" what the page shows
// viewpoints.json   what "Go to..." offers
// site.json   optional: title of the page, Firebase project, old addresses that moved
// baked/   the finished models with their light. They are committed: calculating them takes a graphics card, using them does not.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const viewer = path.dirname(path.dirname(fileURLToPath(import.meta.url))), repo = path.dirname(viewer);
const read = (f, none) => (existsSync(path.join(dir, f)) ? JSON.parse(readFileSync(path.join(dir, f), "utf8")) : none);
export const dir = path.resolve(process.env.PLACES ?? (existsSync(path.join(repo, "places", "models.json")) ? path.join(repo, "places") : path.join(repo, "demo")));
if (!existsSync(path.join(dir, "models.json"))) throw new Error(`There is no models.json in ${dir}.`);
export const only = process.env.ONLY || null;      // a page with this one place and nothing else
const all = read("models.json");
if (only && !all[only]) throw new Error(`There is no place called ${only} in ${dir}.`);
export const models = only ? { [only]: all[only] } : all;
export const viewpoints = read("viewpoints.json", {});
export const baked = path.join(dir, "baked"), glb = (k) => path.join(baked, `${k}.glb`);
export const site = { title: "Walk through", moved: {}, ...read("site.json", {}) };

/** Fingerprint of everything a model is made from: the files and folders under "inputs", its settings, the hook. Texts and viewpoints do not count. */
export function fingerprint(k) {
  const h = createHash("sha256"), { title: _t, page: _p, doors_at_least: _d, inputs = [], ...settings } = models[k];
  const walk = (f) => (statSync(f).isDirectory() ? readdirSync(f).filter((x) => x !== "__pycache__" && !x.includes(".blend")).sort().flatMap((x) => walk(path.join(f, x))) : [f]);
  h.update(JSON.stringify(settings));
  const hook = "export_hook.py", from = existsSync(path.join(dir, hook)) ? [...inputs, hook] : inputs;
  for (const i of from) if (!existsSync(path.join(dir, i))) throw new Error(`"inputs" of ${k} names ${i}, which is not there.`);
  for (const i of from)
    for (const f of walk(path.join(dir, i))) {
      const b = readFileSync(f);                   // line ends differ between computers, the content does not
      h.update(path.relative(dir, f).replaceAll("\\", "/")).update(/\.(py|json|md|txt|svg)$/.test(f) ? b.toString("utf8").replaceAll("\r\n", "\n") : b);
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
      for (const k of Object.keys(models)) if (!ready.includes(k)) this.warn(`${k} has not been exported yet: npm run models -- ${k}`);
      const at = (f, q = "") => JSON.stringify(path.join(baked, f).replaceAll("\\", "/") + q);
      const files = ready.map((k, i) => `import glb${i} from ${at(`${k}.glb`, "?url")};\nimport sky${i} from ${at(`${k}.sky.webp`, "?url")};\nimport { bytes as bytes${i} } from ${at(`${k}.report.json`)};`);
      const list = ready.map((k, i) => `{ id: ${JSON.stringify(k)}, title: ${JSON.stringify(models[k].title)}, places: ${JSON.stringify(viewpoints[k] ?? [])}, ...${JSON.stringify(models[k].page ?? { line: "" })}, url: glb${i}, sky: sky${i}, bytes: bytes${i} }`);
      return `${files.join("\n")}\nexport const models = [${list.join(",\n")}];\nexport const moved = ${JSON.stringify(only ? {} : site.moved)};\nexport const title = ${JSON.stringify(site.title)};\n`;
    },
  };
}
