// Opens a published version like a phone and reports errors: node export/check-live.mjs [address]. Without one, the public page: "url" in site.json, or the address Firebase gives the site.
import { chromium, devices, webkit } from "@playwright/test";
import { models, site } from "./places.mjs";

const base = process.argv[2] ?? site.url ?? `https://${site.site ?? site.project}.web.app`;
let failed = false;
for (const [name, engine, device, args] of [["Android", chromium, "Pixel 7", ["--enable-gpu", "--ignore-gpu-blocklist"]], ["iPhone", webkit, "iPhone 14", []]]) {
  const browser = await engine.launch({ args });
  for (const id of Object.keys(models)) {
    const page = await (await browser.newContext({ ...devices[device] })).newPage(), problems = [];
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text().slice(0, 200)); });
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
    const t = Date.now();
    await page.goto(`${base}/?model=${id}`);
    await page.waitForFunction(() => ["walking", "error"].includes(window.viewer?.state), null, { timeout: 120_000 }).catch(() => problems.push("did not finish loading"));
    const state = await page.evaluate(() => window.viewer?.state);
    if (state !== "walking" || problems.length) failed = true;
    console.log(`${name}, ${id}: ${state} after ${((Date.now() - t) / 1000).toFixed(1)} s`, problems.length ? problems : "without errors");
    await page.close();
  }
  await browser.close();
}
process.exit(failed ? 1 : 0);
