import { BoxGeometry, Ray, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { describe, expect, it } from "vitest";
import { type LampInfo, Lamps } from "../src/lamps";

const info = (): LampInfo => ({
  names: ["Always", "Table", "Porch", "Fire", "Pool"], tint: [[1, 1, 1], [1, 0.8, 0.6], [1, 0.8, 0.6], [1, 0.4, 0.1], [0.4, 0.8, 1]], always: [0, 3], day: [2], evening: [1, 2, 3, 4], follow: { 4: 2 },
  // a plate with two places on a wall that looks along -y in Blender, so its left is west
  taps: [{ at: [-0.035, 0, 1], along: [1, 0], half: [0.035, 0.006, 0.04], lamp: 1, switch: "S1" }, { at: [0.035, 0, 1], along: [1, 0], half: [0.035, 0.006, 0.04], lamp: 2, switch: "S1" }, { at: [1, -0.5, 2], along: [1, 0], half: [0.1, 0.1, 0.1], lamp: 1 }],
  light: [[], [0, 0, 0, 0.5], [5, 5, 0, 0.25], [], []], maps: [], scale: [], blocks: [], block: 64, atlas: 2048,
});
const nothing = new MeshBVH(new BoxGeometry(0.01, 0.01, 0.01).translate(50, 50, 50));
const look = (from: Vector3, to: Vector3): Ray => new Ray(from, to.clone().sub(from).normalize());

describe("lamps", () => {
  it("start as the day or the evening wants it, and what always shines stays on", () => {
    const l = new Lamps(info());
    expect(l.on).toEqual([true, false, true, true, true]);
    l.set(true);
    expect(l.on).toEqual([true, true, true, true, true]);
    expect(l.daylight).toBeLessThan(0.05);
    l.toggle(3);
    expect(l.on[3]).toBe(true);
  });
  it("go on and off, and take along what follows them", () => {
    const l = new Lamps(info());
    l.toggle(2);
    expect([l.on[2], l.on[4], l.tint.value[2]!.length()]).toEqual([false, false, 0]);
    l.toggle(1);
    expect(l.tint.value[1]!.x).toBe(1);
  });
  it("tell the two places on one plate apart, from near and from across the room", () => {
    const l = new Lamps(info());
    for (const far of [0.5, 3]) for (const [x, lamp] of [[-0.035, 1], [0.035, 2]] as const) expect(l.aim(look(new Vector3(0, 1.6, far), new Vector3(x, 1, 0)), nothing)?.lamp).toBe(lamp);
    expect(l.aim(look(new Vector3(0, 1.6, 2), new Vector3(-0.6, 1, 0)), nothing)).toBeNull();
    expect(l.aim(look(new Vector3(0, 1.6, 7), new Vector3(0, 1, 0)), nothing)).toBeNull();
  });
  it("cannot be reached through a wall or a shut door", () => {
    const l = new Lamps(info()), wall = new MeshBVH(new BoxGeometry(4, 4, 0.1).translate(0, 1, 1)), ray = look(new Vector3(0, 1.6, 2), new Vector3(0.035, 1, 0));
    expect(l.aim(ray, wall)).toBeNull();
    expect(l.aim(ray, nothing, 1)).toBeNull();
    expect(l.aim(ray, nothing)).not.toBeNull();
  });
  it("add their light to that of the day", () => {
    const l = new Lamps(info());
    l.toggle(1);
    expect(l.light([0, 0, 0, 1, 2, 2, 0, 0.4])).toEqual([0, 0, 0, 1.5, 2, 2, 0, 0.4, 5, 5, 0, 0.25]);
  });
});
