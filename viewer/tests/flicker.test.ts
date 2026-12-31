import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { apart, flicker, nearFor as tested } from "../export/check-flicker.mjs";
import { nearFor } from "../src/depth";

type Quad = { x: [number, number]; y: [number, number]; z: number; material: string; leaf?: number };

/** A room of 8 x 8 m, in which one starts in the middle, with flat pieces lying in it. */
function room(quads: Quad[], doors: unknown[] = []) {
  const all: Quad[] = [{ x: [-4, 4], y: [-4, 4], z: 0, material: "floor" }, ...quads], mats = [...new Set(all.map((q) => q.material))];
  const P: number[] = [], M: number[] = [], L: number[] = [], N: number[] = [], C: number[] = [], U: number[] = [];
  for (const { x: [a, b], y: [c, d], z, material, leaf = -1 } of all) for (const t of [[a, c, b, c, b, d], [a, c, b, d, a, d]]) {
    P.push(t[0]!, t[1]!, z, t[2]!, t[3]!, z, t[4]!, t[5]!, z);
    M.push(mats.indexOf(material)); L.push(leaf); N.push(0); C.push(-1); U.push(0, 0);
  }
  return { P: Float64Array.from(P), M, L, N, C, U, names: ["room"], mats, clear: mats.map(() => false), doors, layouts: 1, spawn: [0, 0, 0] };
}
const found = (T: unknown, open = false) => flicker(T, { layout: 0, open, all: false }) as { materials: string[]; area: number }[];

describe("flicker", () => {
  it("finds a rug that lies in the floor", () => {
    const f = found(room([{ x: [1, 2], y: [1, 3], z: 0, material: "rug" }]));
    expect(f.length).toBeGreaterThan(0);
    expect(f[0]!.materials).toEqual(["floor", "rug"]);
    expect(f.reduce((s, q) => s + q.area, 0)).toBeCloseTo(2, 1);
  });
  it("is content with a rug 4 mm above it", () => expect(found(room([{ x: [1, 2], y: [1, 3], z: 0.004, material: "rug" }]))).toEqual([]));
  it("lets pieces of one material share a plane", () => expect(found(room([{ x: [1, 2], y: [1, 3], z: 0, material: "floor" }]))).toEqual([]));
  it("wants a tenth of a millimetre between faces seen from across a room, 5 mm from 60 m", () => {
    expect(apart(4)).toBeLessThan(0.0001);
    expect(apart(60)).toBeGreaterThan(0.005);
  });
  it("finds the two sides of a sheet without thickness", () => {
    const T = room([]) as unknown as Record<string, unknown> & { P: Float64Array; M: number[]; L: number[]; N: number[]; C: number[]; U: number[] };      // a wall that is only drawn: front and back in one plane, with other light
    const wall = [[1, -1, 0, 1, 1, 0, 1, 1, 2], [1, -1, 0, 1, 1, 2, 1, -1, 2], [1, 1, 0, 1, -1, 0, 1, 1, 2], [1, -1, 0, 1, -1, 2, 1, 1, 2]];
    T.P = Float64Array.from([...T.P, ...wall.flat()]);
    wall.forEach((_, i) => { T.M.push(0); T.L.push(-1); T.N.push(0); T.C.push(i < 2 ? 0.2 : 0.8); T.U.push(0, 0); });
    expect(found(T).reduce((s, q) => s + q.area, 0)).toBeGreaterThan(3);
  });
  it("lets ground lie in two pieces if both show the same light, and only then", () => {
    const two = (light: number) => {                          // U: far from the origin rounding has moved the light map; W: where it is read on the piece itself
      const T = room([{ x: [1, 2], y: [1, 3], z: 0, material: "floor" }]) as unknown as { U: number[]; W: Float32Array; P: Float64Array };
      T.U = [0, 0, 0, 0, 0.01, 0, 0.01, 0];
      T.W = Float32Array.from({ length: 24 }, (_, k) => { const t = Math.floor(k / 6), c = Math.floor((k % 6) / 2); return 0.5 + T.P[9 * t + 3 * c + (k % 2)]! / 20 + (t > 1 ? light : 0); });
      return found(T).length;
    };
    expect(two(0.0001)).toBe(0);
    expect(two(0.05)).toBeGreaterThan(0);
  });
  it("reckons with the same depth as the page", () => { for (const d of [0, 0.22, 0.45, 0.8, 1.2, 5]) expect(tested(d)).toBeCloseTo(nearFor(d), 9); });
  it("never begins the picture behind a wall, not even in its corners", () => {      // 62 degrees upright, 21:9
    const corner = Math.hypot(1, Math.tan(31 * Math.PI / 180), Math.tan(31 * Math.PI / 180) * 21 / 9);
    for (let d = 0.22; d < 3; d += 0.01) expect(nearFor(d) * corner).toBeLessThan(d);
  });
  it("looks at doors where they stand open", () => {
    const shut = [0, 1, 0, 0, 0, 0, 1], open = [0, 0, 0, 0, 0, 0, 1];                // y up: the flap is one metre above the floor and comes down on it
    const T = room([{ x: [1, 2], y: [1, 2], z: 0, material: "flap", leaf: 0 }], [{ name: "flap", leaves: [{ i: 0, keys: [shut, open] }] }]);
    expect(found(T)).toEqual([]);
    expect(found(T, true).length).toBeGreaterThan(0);
  });
});
