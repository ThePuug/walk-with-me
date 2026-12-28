import { describe, expect, it } from "vitest";
import { freeEnds, halo, type Strip } from "../src/glow";

const line = (a: [number, number, number], b: [number, number, number], layout = 0): Strip => [...a, ...b, 0.02, 1, 1, 1, layout];

describe("the shine round light strips", () => {
  it("has no rounded end where the next piece of the same line follows", () =>
    expect(freeEnds([line([0, 0, 3], [0, 1, 3]), line([0, 1, 3], [0, 2, 3])])).toEqual([[true, false], [false, true]]));
  it("keeps the ends of a corner, and of a line in another layout", () => {
    expect(freeEnds([line([0, 0, 3], [0, 1, 3]), line([0, 1, 3], [1, 1, 3])])).toEqual([[true, true], [true, true]]);
    expect(freeEnds([line([0, 0, 3], [0, 1, 3]), line([0, 1, 3], [0, 2, 3], 1)])).toEqual([[true, true], [true, true]]);
  });
  it("draws one ribbon of two triangles for each strip, in the axes of the page", () => {
    const g = halo([line([1, 2, 3], [4, 5, 6])]).geometry;
    expect(g.index!.count).toBe(6);
    expect([...g.getAttribute("position").array].slice(0, 3)).toEqual([1, 3, -2]);
  });
});
