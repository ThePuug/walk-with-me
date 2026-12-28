import { expect, it } from "vitest";
import { inRoom, type LayoutRoom } from "../src/models";

const see: [string, string] = ["a", "b"];

it("a room without heights counts on every floor", () => {
  const l: LayoutRoom = { see, room: [[0, 0, 5, 4]] };
  expect(inRoom(l, 2, 2, 0)).toBe(true);
  expect(inRoom(l, 2, 2, 7.2)).toBe(true);
  expect(inRoom(l, 6, 2, 0)).toBe(false);
});

it("a room with heights does not count on the floor above it", () => {
  const l: LayoutRoom = { see, room: [[0, 0, 5, 4, -3.8, -1.5]] };
  expect(inRoom(l, 2, 2, -3.6)).toBe(true);
  expect(inRoom(l, 2, 2, 0)).toBe(false);
});
