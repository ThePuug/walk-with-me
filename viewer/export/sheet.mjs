// One picture with all viewpoints that look different from last time: node export/sheet.mjs [place ...] [--layout 1] [--all] [--at https://address]
// Shows dist/, so build first, or a published page. --all puts every viewpoint on the sheet, also those that look as before.
// Single pictures lie in raw/pictures/PLACE/LAYOUT, the sheet beside them. Looking at one sheet costs as much as looking at one picture.
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { models } from "./places.mjs";
import { viewer } from "./say.mjs";

const args = process.argv.slice(2), value = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const places = args.filter((a) => a in models), layout = Number(value("--layout") ?? 0), W = 960, H = 600, SMALL = [384, 240], COLUMNS = 4, MOST = 20;
const dist = path.join(viewer, "dist"), types = { html: "text/html", js: "text/javascript", css: "text/css", wasm: "application/wasm", webp: "image/webp", png: "image/png", webmanifest: "application/manifest+json" };
let base = value("--at"), server = null;
if (!base) {
  if (!existsSync(path.join(dist, "index.html"))) throw new Error("There is no dist/. Build first: npm run build");
  server = createServer((q, a) => {
    const f = path.join(dist, decodeURIComponent(new URL(q.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!f.startsWith(dist + path.sep) || !existsSync(f) || !statSync(f).isFile()) { a.writeHead(404).end(); return; }
    a.writeHead(200, { "content-type": types[path.extname(f).slice(1)] ?? "application/octet-stream", "content-length": statSync(f).size });
    createReadStream(f).pipe(a);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
}
const data = (b) => `data:image/png;base64,${b.toString("base64")}`;
const browser = await chromium.launch({ args: process.platform === "win32" ? ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] : ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = false;
try {
  const desk = await browser.newPage();                // compares pictures and puts the sheet together
  for (const place of places.length ? places : Object.keys(models)) {
    const page = await browser.newPage({ viewport: { width: W, height: H } }), problems = [];
    page.on("pageerror", (e) => problems.push(e.message.slice(0, 200)));
    await page.goto(`${base}/?model=${place}&layout=${layout}`);
    await page.waitForFunction(() => ["walking", "error"].includes(window.viewer?.state), null, { timeout: 180_000 }).catch(() => problems.push("did not finish loading"));
    if (problems.length || await page.evaluate(() => window.viewer?.state) !== "walking") { failed = true; console.log(`FAILED ${place} does not open: ${problems.join("; ")}`); await page.close(); continue; }
    await page.addStyleTag({ content: "body *:not(canvas):not(:has(canvas)) { opacity: 0 !important }" });      // still there, so that the list can be used
    const list = page.locator("select").filter({ has: page.locator("option[value='start']") }), spots = await list.evaluate((s) => [...s.options].filter((o) => /^\d+\.\d+$/.test(o.value)).map((o) => [o.value, o.textContent]));
    const folder = path.join(viewer, "raw", "pictures", place, String(layout)), shown = [];
    mkdirSync(folder, { recursive: true });
    for (const [id, name] of spots) {
      await list.selectOption(id, { force: true });
      await page.waitForTimeout(900);                  // the eye gets used to the light of the room
      const file = path.join(folder, `${id}.png`), old = existsSync(file) ? readFileSync(file) : null, now = await page.screenshot();
      const differs = old === null ? 1 : await desk.evaluate(async ([a, b, w, h]) => {
        const [p, q] = await Promise.all([a, b].map(async (src) => { const i = new Image(); i.src = src; await i.decode(); const c = new OffscreenCanvas(w, h).getContext("2d"); c.drawImage(i, 0, 0, w, h); return c.getImageData(0, 0, w, h).data; }));
        let n = 0;
        for (let i = 0; i < p.length; i += 4) if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 12) n++;
        return n / (w * h);
      }, [data(old), data(now), W / 4, H / 4]);
      writeFileSync(file, now);
      if (differs > 0.002 || args.includes("--all")) shown.push([name, now]);
    }
    await page.close();
    console.log(`${place}: ${spots.length} viewpoints, ${shown.length} ${args.includes("--all") ? "on the sheet" : "look different from last time or are new"}`);
    const sheet = (k) => path.join(viewer, "raw", "pictures", `${place}-${layout}${k ? `-${k + 1}` : ""}.jpg`);
    for (let k = 0; k < 20; k++) rmSync(sheet(k), { force: true });       // no sheet from last time stays behind
    for (let k = 0; k * MOST < shown.length; k++) {
      const out = sheet(k), part = shown.slice(k * MOST, (k + 1) * MOST);
      await desk.setViewportSize({ width: SMALL[0] * Math.min(COLUMNS, part.length), height: SMALL[1] * Math.ceil(part.length / COLUMNS) });
      await desk.setContent(`<style>body { margin: 0; display: flex; flex-wrap: wrap; font: 14px sans-serif } figure { margin: 0; position: relative; width: ${SMALL[0]}px; height: ${SMALL[1]}px } img { width: 100%; height: 100% } figcaption { position: absolute; left: 0; bottom: 0; padding: 1px 6px; background: #000b; color: #fff }</style>`);
      await desk.evaluate(async (all) => { for (const [name, src] of all) { const f = document.createElement("figure"), i = new Image(), c = document.createElement("figcaption"); i.src = src; c.textContent = name; f.append(i, c); document.body.append(f); await i.decode(); } }, part.map(([n, b]) => [n, data(b)]));
      await desk.screenshot({ path: out, type: "jpeg", quality: 82 });
      console.log(`   ${out}`);
    }
  }
} finally { await browser.close(); server?.close(); }
process.exit(failed ? 1 : 0);
