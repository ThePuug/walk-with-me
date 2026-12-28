// Publishes the page on Firebase Hosting: node export/deploy.mjs preview | live | only <place>
// The project is "project" in site.json of the places. FIREBASE_ACCOUNT names the Google account, if the computer knows several.
import { spawnSync } from "node:child_process";
import { site } from "./places.mjs";

const [what, id] = process.argv.slice(2), { project } = site, account = process.env.FIREBASE_ACCOUNT ? ["--account", process.env.FIREBASE_ACCOUNT] : [];
const run = (cmd, args, env = {}) => { if (spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, ...env } }).status !== 0) process.exit(1); };
if (!project) throw new Error('No "project" in site.json of the places.');
if (what === "live") run("npx", ["firebase", "hosting:clone", `${project}:preview`, `${project}:live`, "--project", project, ...account]);
else if (what === "preview" || (what === "only" && id)) {
  run("npm", ["run", "build"], what === "only" ? { ONLY: id } : {});
  run("npx", ["firebase", "hosting:channel:deploy", what === "only" ? id : "preview", "--expires", "30d", "--project", project, ...account]);
} else throw new Error("Say what to publish: preview, live, or only <place>.");
