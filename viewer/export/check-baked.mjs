// Are the finished models up to date? node export/check-baked.mjs. Fails if one is missing or was made from other files than those here.
import { existsSync, readFileSync } from "node:fs";
import { fingerprint, glb, missing, models, report } from "./places.mjs";

for (const k of missing) console.error(`${k} is not here. If its folder is a submodule: git submodule update --init ${k}`);
let bad = 0;
for (const k of Object.keys(models)) {
  const was = existsSync(report(k)) && existsSync(glb(k)) ? JSON.parse(readFileSync(report(k), "utf8")).made_from : null, now = fingerprint(k);
  const say = was === null ? "is missing" : was === now ? "is up to date" : "was made from an older version of its files";
  if (was !== now) bad++;
  console.log(`${k} ${say}`);
}
if (bad) { console.error("Run `npm run models -- <place>` on a computer with a graphics card and commit baked/."); process.exit(1); }
if (missing.length) process.exit(1);
