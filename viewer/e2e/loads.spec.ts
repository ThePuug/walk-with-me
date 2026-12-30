import { expect, test } from "@playwright/test";
import { models } from "../export/places.mjs";

// Does every place open, without errors and without asking other servers? The only browser test of whole houses that runs without a graphics card:
// there one picture of a house takes seconds, far too slow to walk around in.
for (const id of Object.keys(models)) {
  test(`${id} opens without errors`, async ({ page, baseURL }) => {
    test.setTimeout(300_000);
    const own = new URL(baseURL!).host, problems: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("requestfailed", (r) => problems.push(`failed: ${r.url()}`));
    page.on("request", (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.host !== own) problems.push(`another server: ${r.url()}`); });
    await page.goto(`/?model=${id}`);
    await expect.poll(() => page.evaluate(() => (window as unknown as { viewer?: { state: string } }).viewer?.state), { timeout: 240_000, intervals: [2000] }).toBe("walking");
    expect(problems).toEqual([]);
  });
}
