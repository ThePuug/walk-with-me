import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

// Places in folders of their own, as submodules bring them: models.json names the folder. What they share lies beside them.
const top = mkdtempSync(path.join(tmpdir(), "places-")), git = (cwd: string, ...a: string[]) => spawnSync("git", a, { cwd });
afterAll(() => rmSync(top, { recursive: true, force: true }));
const list = (places: object) => writeFileSync(path.join(top, "models.json"), JSON.stringify(places));
const check = () => { const r = spawnSync(process.execPath, ["export/check-baked.mjs"], { env: { ...process.env, PLACES: top, ONLY: "" }, encoding: "utf8" }); return { ok: r.status === 0, text: r.stdout + r.stderr }; };

cpSync("../demo", path.join(top, "demo"), { recursive: true });
cpSync("../helpers", path.join(top, "helpers"), { recursive: true });
mkdirSync(path.join(top, "away"));
git(top, "init", "-q");
git(path.join(top, "demo"), "init", "-q");

it("finds a place in a repo of its own, and tells when it has changed", () => {
  list({ demo: "demo" });
  expect(check()).toMatchObject({ ok: true, text: expect.stringContaining("demo is up to date") });
  writeFileSync(path.join(top, "demo", "build_demo.py"), "changed");
  expect(check()).toMatchObject({ ok: false, text: expect.stringContaining("demo was made from an older version") });
  cpSync("../demo/build_demo.py", path.join(top, "demo", "build_demo.py"));
});

it("does not let a folder that was not fetched pass the check", () => {
  list({ demo: "demo", away: "away" });
  expect(check()).toMatchObject({ ok: false, text: expect.stringMatching(/away is not here[^]*demo is up to date|demo is up to date[^]*away is not here/) });
});
