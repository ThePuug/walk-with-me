// All checks in one go, one line each: node export/verify.mjs [place ...] [--flicker] [--pictures] [--browser]
// Always: are the models up to date, the tests, the build, the last gate. The three others take longer and are asked for by name.
// --flicker and --pictures look at the places that are named, or at all. What each check says in full lies in raw/log.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { models } from "./places.mjs";
import { quiet, viewer, why } from "./say.mjs";

const args = process.argv.slice(2), known = ["--flicker", "--pictures", "--browser"], places = args.filter((a) => a in models);
const wrong = args.filter((a) => !(a in models) && !known.includes(a));
if (wrong.length) { console.error(`Neither a place nor a check: ${wrong.join(", ")}`); process.exit(2); }
let bad = 0;
function check(name, extra = [], say = () => "") {
  const r = quiet(name.replace(":", "-"), "npm", ["run", "-s", name, ...(extra.length ? ["--", ...extra] : [])], { shell: true });
  if (!r.ok) bad++;
  console.log(`${r.ok ? "ok    " : "FAILED"} ${name.padEnd(13)} ${String(r.seconds).padStart(4)} s  ${r.ok ? say(r.text) : r.file}`.trimEnd());
  if (!r.ok) console.log(why(r.text));
  return r.ok;
}
const last = (t) => t.trim().split(/\r?\n/).at(-1).trim();
check("check:baked");
check("test", [], (t) => t.match(/Tests\s+(.*)/)?.[1] ?? "");
const built = check("build") && check("check:dist", [], last);
if (args.includes("--flicker")) for (const p of places.length ? places : Object.keys(models)) {
  const spots = (t) => t.split(/\r?\n/).filter((l) => / cm2 /.test(l)), old = path.join(viewer, "raw", "log", `flicker-${p}.txt`);
  const before = existsSync(old) ? new Set(spots(readFileSync(old, "utf8"))) : null;
  const r = quiet(`flicker-${p}`, "npm", ["run", "-s", "check:flicker", "--", p], { shell: true, env: { ...process.env, EVERY_SPOT: "1" } });
  const line = r.text.split(/\r?\n/).find((l) => l.startsWith(`${p}: `)), all = spots(r.text), fresh = before ? all.filter((l) => !before.has(l)) : all;
  if (!line) { bad++; console.log(`FAILED flicker ${p}  ${r.file}\n${why(r.text)}`); continue; }
  console.log(`${all.length ? "look  " : "ok    "} flicker       ${String(r.seconds).padStart(4)} s  ${line}${before ? `, ${fresh.length} not there last time` : ""}${fresh.length > 8 ? `, all in ${r.file}` : ""}`);
  for (const l of fresh.slice(0, 8)) console.log(`   ${l.trim()}`);
}
if (built && args.includes("--pictures")) {
  const r = quiet("sheet", process.execPath, [path.join(viewer, "export", "sheet.mjs"), ...places]);
  if (!r.ok) bad++;
  console.log(r.ok ? r.text.trim() : `FAILED pictures  ${r.file}\n${why(r.text)}`);
}
if (built && args.includes("--browser")) check("test:browser", [], (t) => t.match(/\d+ passed.*/)?.[0] ?? "");
process.exit(bad ? 1 : 0);
