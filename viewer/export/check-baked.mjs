// Are the finished models up to date? node export/check-baked.mjs. Fails if one is missing or was made from other files than those here.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { baked, fingerprint, glb, models } from "./places.mjs";

let bad = 0;
for (const k of Object.keys(models)) {
  const report = path.join(baked, `${k}.report.json`), was = existsSync(report) && existsSync(glb(k)) ? JSON.parse(readFileSync(report, "utf8")).made_from : null, now = fingerprint(k);
  const say = was === null ? "is missing" : was === now ? "is up to date" : "was made from an older version of its files";
  if (was !== now) bad++;
  console.log(`${k} ${say}`);
}
if (bad) { console.error("Run `npm run models -- <place>` on a computer with a graphics card and commit baked/."); process.exit(1); }
