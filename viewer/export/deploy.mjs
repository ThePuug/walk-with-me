// Publishes the page on Firebase Hosting: node export/deploy.mjs preview | live | publish | only <place> [--built]
//   preview    the preview link, for 30 days
//   live       copies exactly that preview to the public page
//   publish    puts the page on the public page directly: for CI, after its tests
//   only       a page with one place, on a link of its own
// --built takes viewer/dist as it is; otherwise the page is built first.
// "project" in site.json of the places is the Firebase project, "site" the hosting site in it, if it is not the main one. FIREBASE_ACCOUNT names the Google account, if the computer knows several.
// In CI, Google knows the job by its identity (workload identity federation): no key and no account to name.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { site } from "./places.mjs";

const args = process.argv.slice(2), built = args.includes("--built"), [what, id] = args.filter((a) => a !== "--built"), { project, site: host = project } = site;
const account = process.env.FIREBASE_ACCOUNT ? ["--account", process.env.FIREBASE_ACCOUNT] : [];
const run = (cmd, a, env = {}) => { if (spawnSync(cmd, a, { stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } }).status !== 0) process.exit(1); };
// firebase.json with the site in it: the tools take it from nowhere else. Beside the original, because its paths count from there
const config = "_firebase.json", settings = JSON.parse(readFileSync("firebase.json", "utf8"));
writeFileSync(config, JSON.stringify({ ...settings, hosting: { site: host, ...settings.hosting } }, null, 2));
const firebase = (...a) => run("npx", ["firebase", ...a, "--config", config, "--project", project, ...account]);
const build = (env) => { if (!built) run("npm", ["run", "build"], env); };
if (!project) throw new Error('No "project" in site.json of the places.');
if (what === "live") firebase("hosting:clone", `${host}:preview`, `${host}:live`);
else if (what === "preview") { build(); firebase("hosting:channel:deploy", "preview", "--expires", "30d"); }
else if (what === "publish") { build(); firebase("deploy", "--only", "hosting"); }
else if (what === "only" && id) { build({ ONLY: id }); firebase("hosting:channel:deploy", id, "--expires", "30d"); }
else throw new Error("Say what to publish: preview, live, publish, or only <place>.");
