// Exports and packs places: node export/make-models.mjs [place ...] [--build] [--samples 256]
// --build makes the .blend first, with the steps under "build" in models.json. Without --samples, "samples" there counts, or 256.
// Blender is looked for in BLENDER, then in the usual Windows folder, then in the PATH. The .blend files are only read.
// Prints what came out. Every step with its time lies in raw/log/export-PLACE.txt and pack-PLACE.txt.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baked, fingerprint, glb, home, missing, models, report } from "./places.mjs";
import { keep } from "./say.mjs";

const here = path.dirname(fileURLToPath(import.meta.url)), viewer = path.dirname(here);
const args = process.argv.slice(2), i = args.indexOf("--samples"), asked = i >= 0 ? args[i + 1] : null;
const names = args.filter((a, k) => a in models && (i < 0 || k !== i + 1));
for (const a of args) if (missing.includes(a)) throw new Error(`${a} is not here. If its folder is a submodule: git submodule update --init ${a}`);
const usual = "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe";
const blender = process.env.BLENDER ?? (existsSync(usual) ? usual : "blender");
const sum = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");

for (const name of names.length ? names : Object.keys(models)) {
  const dir = home(name), samples = asked ?? String(models[name].samples ?? 256);
  const blend = path.join(dir, models[name].blend), raw = path.join(viewer, "raw", name);
  const run = (cmd, a) => { const r = spawnSync(cmd, a, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28 }); return { ok: r.status === 0, text: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}` }; };
  if (args.includes("--build")) for (const step of models[name].build ?? []) {
    console.log(`== ${name}: Blender ${step.join(" ")}`);
    const r = run(blender, ["--background", "--python-exit-code", "1", ...step]);
    if (!r.ok) throw new Error(`Building ${name} failed.\n${r.text.split(/\r?\n/).filter((l) => /Error|Traceback|line \d+/.test(l)).slice(-12).join("\n")}`);
  }
  if (!existsSync(blend)) throw new Error(`${blend} is missing. Add --build to make it.`);
  const before = sum(blend), print = fingerprint(name);
  mkdirSync(baked(name), { recursive: true });
  rmSync(raw, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });
  console.log(`== ${name}: Blender, ${samples} light samples`);
  const a = run(blender, ["--background", blend, "--python-exit-code", "1", "--python", path.join(here, "export_glb.py"), "--", name, raw, "--places", dir, "--samples", samples]);
  console.log(`   every step: ${keep(`export-${name}`, a.text)}`);
  const said = a.text.split(/\r?\n/).filter((l) => /^EXPORT +[\d.]+s (light|doors|thinned)|Error|Traceback|line \d+|may not be published/.test(l)).map((l) => (l.length > 220 ? `${l.slice(0, 217)}...` : l));
  console.log(said.slice(0, 20).join("\n"));
  if (sum(blend) !== before) throw new Error(`${models[name].blend} changed during the export. This must never happen.`);
  if (!a.ok || !existsSync(path.join(raw, "report.json"))) throw new Error(`The export of ${name} failed.\n${a.text.trim().split(/\r?\n/).filter((l) => !/^EXPORT|^Fra:|\| (Mem|Bake|Sample)/.test(l)).slice(-12).join("\n")}`);
  const b = run(process.execPath, [path.join(here, "pack.mjs"), raw, glb(name)]);
  keep(`pack-${name}`, b.text);
  console.log(b.text.split(/\r?\n/).filter((l) => (b.ok ? /^PACK \S+\.glb/ : /^PACK|rror/).test(l)).slice(-12).join("\n"));
  if (!b.ok) throw new Error(`Packing ${name} failed.`);
  writeFileSync(report(name), `${JSON.stringify({ ...JSON.parse(readFileSync(report(name), "utf8")), samples: Number(samples), made_from: print }, null, 1)}\n`);
}
