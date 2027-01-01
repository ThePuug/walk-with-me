import { existsSync, statSync } from "node:fs";
import { Ray, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { collision, reachable } from "../export/check-walk";
import { Doors } from "../src/doors";
import { Lamps } from "../src/lamps";
import { Player } from "../src/player";
import { glb, models as settings, viewpoints as places } from "../export/places.mjs";

// Runs on the finished .glb files. They are build products, so a fresh clone without them skips this part.
const models = Object.keys(settings);
vi.setConfig({ testTimeout: 180_000 });              // a house with 300 doors takes its time on a slow computer

it("every model has a list of places", () => expect(Object.keys(places)).toEqual(expect.arrayContaining(models)));

for (const [name, layout] of models.flatMap((n) => Array.from({ length: settings[n]!.layouts?.length ?? 1 }, (_, k) => [n, k] as const))) {
  const file = glb(name);
  const list = places[name]!.flatMap((g) => g.places).filter((p) => (p.layout ?? layout) === layout);
  describe.skipIf(!existsSync(file))(`the ${name}${settings[name]!.layouts ? `, ${settings[name]!.layouts![layout]!.join(" and ")}` : ""}`, () => {
    it("has every layout that models.json names", async () => expect((await collision(file, layout)).layouts).toBe(settings[name]!.layouts?.length ?? 1));
    it("is smaller than 100 MB", () => expect(statSync(file).size).toBeLessThan(100e6));
    it("puts you on the floor at every place, not on or inside the furniture", async () => {
      const { bvh, spawn } = await collision(file, layout), p = new Player(bvh, spawn), wrong: string[] = [];
      for (const { name: n, at: [x, y, z] } of list) {
        p.place(x!, z!, -y!);
        for (let t = 0; t < 1; t += 1 / 60) p.update(1 / 60, { x: 0, z: 0 });
        const off = Math.hypot(p.feet.x - x!, p.feet.z + y!), high = p.feet.y - z!;
        if (off > 0.15 || Math.abs(high) > 0.15 || !p.grounded) wrong.push(`${n}: ${off.toFixed(2)} m aside, ${high.toFixed(2)} m high`);
      }
      expect(wrong).toEqual([]);
    });
    it("can be walked through from the start to every place", async () => {
      const { bvh, spawn, doors } = await collision(file, layout), d = new Doors(doors);      // doors as they stand at the start
      const found = reachable(bvh, spawn, list.map((p) => new Vector3(...(p.at as [number, number, number]))), () => d.solid());
      expect(found.missing.map((i) => list[i]!.name), `${found.spots} spots tried`).toEqual([]);
    }, 900_000);
    it("lets nobody through a shut door", async () => {
      const { bvh, spawn, doors } = await collision(file, layout), passed: string[] = [];
      for (const x of doors) for (const l of x.leaves.filter((q) => q.way)) {
        const d = new Doors([{ ...x, open: 0 }]), b = [...d.solid()].find((q) => q.box.getSize(new Vector3()).y > 0.9)!, mid = b.box.getCenter(new Vector3()), t = b.triangles.map((q) => ({ n: q.getNormal(new Vector3()), a: q.getArea() })).sort((p, q) => q.a - p.a)[0]!.n;
        for (const s of [-1, 1]) {
          const p = new Player(bvh, spawn, () => d.solid()), side = (): number => (p.feet.x - mid.x) * t.x + (p.feet.z - mid.z) * t.z;
          p.place(mid.x + t.x * s * 0.6, b.box.min.y + 0.1, mid.z + t.z * s * 0.6);
          if (side() * s < 0.3 || Math.abs(p.feet.y - b.box.min.y) > 0.45) continue;      // no room to stand on this side
          for (let k = 0; k < 120; k++) p.update(1 / 60, { x: -t.x * s, z: -t.z * s });
          if (side() * s < 0 && p.respawns <= 1) passed.push(x.name);
        }
        void l;
      }
      expect([...new Set(passed)]).toEqual([]);
    });
    it("has doors, cupboards and drawers that move and can be aimed at", async () => {
      const { bvh, doors } = await collision(file, layout), d = new Doors(doors.map((x) => ({ ...x, open: 0 }))), hidden: string[] = [];
      expect(d.list.length).toBeGreaterThanOrEqual(settings[name]!.doors_at_least ?? 1);
      expect(new Set(doors.flatMap((x) => x.leaves.map((l) => l.i))).size, "no leaf twice").toBe(doors.flatMap((x) => x.leaves).length);
      for (const x of doors) {
        const me = d.list.find((y) => y.name === x.name && y.leaves[0]!.info.i === x.leaves[0]!.i)!, l = me.leaves[0]!, mid = l.box.getCenter(new Vector3());
        // from somewhere in front of the shut leaf its middle must be in sight
        const seen = [0.5, 1].some((r) => Array.from({ length: 32 }, (_, k) => k).some((k) => [0, 0.5, -0.4].some((h) => {
          const a = (k * Math.PI) / 16, from = mid.clone().add(new Vector3(Math.cos(a) * r, h * r, Math.sin(a) * r));
          return d.aim(new Ray(from, mid.clone().sub(from).normalize()), bvh) === me;
        })));
        if (!seen) hidden.push(x.name);
        // a leaf you could walk through has to be as large as a door: a hinge or a handle taken for the leaf would let people pass
        for (const w of x.leaves.filter((q) => q.way)) { const e = [0, 1, 2].map((k) => w.box[k + 3]! - w.box[k]!).sort((p, q) => q - p); if (e[0]! < 0.95 || e[1]! < 0.35) hidden.push(`${x.name}: its leaf measures only ${e.map((v) => v.toFixed(2)).join(" x ")}`); }
      }
      expect(hidden).toEqual([]);
    });
    it("has light switches that can be aimed at, each of them at its own lamps", async () => {
      const { bvh, lamps } = await collision(file, layout);
      if (!settings[name]!.lamps) { expect(lamps).toBeUndefined(); return; }
      const l = new Lamps(lamps!), missed: string[] = [];
      expect(new Set(l.targets.filter((t) => t.info.switch).map((t) => t.info.switch)).size).toBeGreaterThan(0);
      for (const t of l.targets.filter((x) => x.info.switch)) {
        const from = [0.5, 1, 1.6].map((r) => t.middle.clone().addScaledVector(t.front, -r).add(new Vector3(0, 0.1 * r, 0))).concat([0.5, 1, 1.6].map((r) => t.middle.clone().addScaledVector(t.front, r).add(new Vector3(0, 0.1 * r, 0))));
        if (!from.some((p) => l.aim(new Ray(p, t.middle.clone().sub(p).normalize()), bvh)?.lamp === t.info.lamp)) missed.push(`${t.info.switch}: ${lamps!.names[t.info.lamp]}`);
      }
      expect(missed).toEqual([]);
    });
  });
}
