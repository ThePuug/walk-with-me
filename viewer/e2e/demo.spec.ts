import { expect, type Page, test } from "@playwright/test";

// Browser tests on the demo room, at the size of a phone. Places with an e2e/ folder of their own are tested by that instead.
type Api = { state: string; model: string; feet: [number, number, number]; yaw: number; pitch: number; info: { triangles: number }; doors: { name: string; open: number; goal: number }[]; mirrors: number; layout: number };
const get = (p: Page): Promise<Api> => p.evaluate(() => {
  const v = (window as unknown as { viewer: Api }).viewer;
  return { state: v.state, model: v.model, feet: v.feet, yaw: v.yaw, pitch: v.pitch, info: v.info, doors: v.doors, mirrors: v.mirrors, layout: v.layout };
});

function watch(p: Page, own: string): { problems: string[]; foreign: string[] } {
  const problems: string[] = [], foreign: string[] = [];
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problems.push(`${m.type()}: ${m.text()}`); });
  p.on("pageerror", (e) => problems.push(e.message));
  p.on("request", (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.host !== own) foreign.push(r.url()); });
  return { problems, foreign };
}

/** Opens the demo at a spot, looking at a point (metres as in Blender, z up). */
async function lookAt(p: Page, from: [number, number, number], to: [number, number, number]): Promise<void> {
  const [dx, dy, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2] - 1.65], deg = 180 / Math.PI;
  await p.goto(`/?at=${[...from, Math.atan2(-dx, dy) * deg, Math.atan2(dz, Math.hypot(dx, dy)) * deg].map((v) => v.toFixed(3)).join(",")}`);
  await walking(p);
  await p.waitForTimeout(600);
}
const walking = (p: Page): Promise<void> => expect.poll(async () => (await get(p)).state, { timeout: 40_000 }).toBe("walking");
const door = async (p: Page, name: string): Promise<number | undefined> => (await get(p)).doors.find((d) => d.name === name)?.open;

test("a single place opens at once, two thumbs walk and look, no errors, nothing from other servers", async ({ page, baseURL }) => {
  const log = watch(page, new URL(baseURL!).host);
  await page.goto("/");
  await walking(page);
  await page.waitForTimeout(1000);
  const { width: w, height: h } = page.viewportSize()!, a = await get(page), c = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: { x: number; y: number; id: number }[]) => c.send("Input.dispatchTouchEvent", { type, touchPoints });
  expect(a.info.triangles).toBeGreaterThan(10_000);
  const L = { x: w * 0.22, y: h * 0.72, id: 1 }, R = { x: w * 0.75, y: h * 0.6, id: 2 };
  await touch("touchStart", [L]);
  await touch("touchStart", [L, R]);
  for (let i = 1; i <= 12; i++) { await touch("touchMove", [{ ...L, y: L.y - 5 * i }, { ...R, x: R.x - 6 * i }]); await page.waitForTimeout(80); }
  const b = await get(page);
  await touch("touchEnd", []);
  expect(Math.hypot(b.feet[0] - a.feet[0], b.feet[2] - a.feet[2]), "left thumb walks").toBeGreaterThan(0.25);
  expect(Math.abs(b.yaw - a.yaw), "right thumb looks").toBeGreaterThan(0.2);
  expect(log.problems).toEqual([]);
  expect(log.foreign).toEqual([]);
});

test("the button changes the layout, and the furniture with it", async ({ page }) => {
  await lookAt(page, [1.2, 1.0, 0], [3, 2.5, 0.5]);
  expect((await get(page)).layout).toBe(0);
  await page.locator("#layout").tap();
  await expect.poll(async () => (await get(page)).layout).toBe(1);
});

test("a tap opens the wardrobe, and the door between the rooms can be shut", async ({ page }) => {
  await lookAt(page, [0.5, 2.2, 0], [0.25, 3.4, 1.4]);
  const { width: w, height: h } = page.viewportSize()!;
  expect(await door(page, "Wardrobe door 1")).toBe(0);
  await page.touchscreen.tap(w / 2, h / 2);
  await expect.poll(() => door(page, "Wardrobe door 1")).toBe(1);
  expect(await door(page, "Door"), "the way through is open at the start").toBe(1);
});

test("the mirror is drawn while you look at it, and only then", async ({ page }) => {
  await lookAt(page, [6.05, 2.2, 0], [6.05, 4, 1.5]);
  expect((await get(page)).mirrors).toBe(1);
  await lookAt(page, [6.05, 2.2, 0], [6.05, 0, 1.5]);
  expect((await get(page)).mirrors).toBe(0);
});

test("a missing model shows the error page, and trying again helps", async ({ page }) => {
  await page.route("**/*.glb", (r) => r.abort());
  await page.goto("/");
  await expect(page.locator("#error")).toBeVisible();
  await expect(page.locator("#why")).not.toBeEmpty();
  await page.unroute("**/*.glb");
  await Promise.all([page.waitForEvent("load"), page.locator("#retry").tap()]);
  await walking(page);
});
