import { BoxGeometry, Matrix4, Mesh, Ray, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { describe, expect, it } from "vitest";
import { type DoorInfo, Doors, placeOf } from "../src/doors";
import { Player, worldPositions } from "../src/player";
import { BufferAttribute, BufferGeometry } from "three";

const box = (w: number, h: number, d: number, x: number, y: number, z: number): Mesh => { const m = new Mesh(new BoxGeometry(w, h, d)); m.position.set(x, y, z); m.updateMatrixWorld(true); return m; };
/** A floor and a wall across it at z = 0 with an opening 1 m wide in the middle, and a cupboard at x = 4. */
const house = (): MeshBVH => new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(worldPositions([
  box(20, 0.1, 20, 0, -0.05, 0), box(6, 2.5, 0.1, -3.5, 1.25, 0), box(6, 2.5, 0.1, 3.5, 1.25, 0), box(1, 2, 0.6, 4, 1, 3),
]), 3)));
const S = Math.SQRT1_2;
/** Hinged at x = -0.5, opens towards +z by 90 degrees. The leaf reaches from its hinge along +x. */
const door = (open: number): DoorInfo => ({ name: "door", open, leaves: [{ i: 0, keys: [[-0.5, 0, 0, 0, 0, 0, 1], [-0.5, 0, 0, 0, -S, 0, S]], box: [0, 0, -0.02, 1, 2, 0.02], all: [0, 0, -0.06, 1, 2, 0.06], way: true }] });
/** A drawer in the cupboard, coming out towards +z. */
const drawer: DoorInfo = { name: "drawer", open: 0, leaves: [{ i: 1, keys: [[3.5, 1, 3.3, 0, 0, 0, 1], [3.5, 1, 3.7, 0, 0, 0, 1]], box: [0, 0, 0, 1, 0.3, 0.02], all: [0, 0, 0, 1, 0.3, 0.05], way: false }] };
const walk = (p: Player, d: Doors, seconds: number, z: number): void => { for (let t = 0; t < seconds; t += 1 / 60) { d.update(1 / 60, (b) => p.clear(b)); p.update(1 / 60, { x: 0, z }); } };

describe("doors", () => {
  it("moves on the way between the stored places", () => {
    const m = placeOf(door(0).leaves[0]!.keys, 0.5, new Matrix4()), end = new Vector3(1, 0, 0).applyMatrix4(m);
    expect(end.x).toBeCloseTo(-0.5 + S, 5);
    expect(end.z).toBeCloseTo(S, 5);
    const bent = [[0, 0, 0, 0, 0, 0, 1], [1, 0, 0, 0, 0, 0, 1], [1, 1, 0, 0, 0, 0, 1]];
    expect(new Vector3().setFromMatrixPosition(placeOf(bent, 0.75, m)).toArray()).toEqual([1, 0.5, 0]);
    expect(new Vector3().setFromMatrixPosition(placeOf(bent, 1, m)).toArray()).toEqual([1, 1, 0]);
  });

  it("lets nobody through while shut, and everybody once open", () => {
    const d = new Doors([door(0)]), p = new Player(house(), new Vector3(0, 0, -2), () => d.solid());
    walk(p, d, 3, 1);
    expect(p.feet.z).toBeLessThan(-0.2);
    d.toggle(d.list[0]!);
    walk(p, d, 3, 1);
    expect(p.feet.z).toBeGreaterThan(1);
  });

  it("knows how far away a leaf is, wherever it stands", () => {
    const eye = new Vector3(-0.1, 1.5, 0.6), shut = new Doors([door(0)]), open = new Doors([door(1)]);      // beside the leaf once it is open
    expect(shut.distance(eye, 3)).toBeCloseTo(0.6 - 0.06 - 0.015, 2);
    expect(open.distance(eye, 3)).toBeCloseTo(0.4 - 0.06 - 0.015, 2);
    expect(open.distance(new Vector3(9, 1, 9), 1.3)).toBe(1.3);
  });

  it("shuts a cupboard door only after the drawers behind it are in", () => {
    const front: DoorInfo = { name: "front", open: 0, leaves: [{ i: 0, keys: [[3.5, 0.5, 3.4, 0, 0, 0, 1], [3.5, 0.5, 3.4, 0, -S, 0, S]], box: [0, 0, 0, 1, 1.5, 0.02], all: [0, 0, 0, 1, 1.5, 0.05], way: false }] };
    const other = { ...drawer, name: "drawer beside it", leaves: [{ ...drawer.leaves[0]!, i: 2, keys: [[5, 1, 3.3, 0, 0, 0, 1], [5, 1, 3.7, 0, 0, 0, 1]] }] };
    const d = new Doors([front, drawer, other]), [f, w, o] = d.list as [Doors["list"][number], Doors["list"][number], Doors["list"][number]], go = (s: number): void => { for (let t = 0; t < s; t += 1 / 60) d.update(1 / 60, () => true); };
    expect(f.behind).toEqual([w]);
    for (const x of [f, w, o]) d.toggle(x);
    go(2);
    expect([f.t, w.t, o.t]).toEqual([1, 1, 1]);
    d.toggle(f);
    go(0.1);
    expect(f.t, "waits").toBe(1);
    expect(w.t).toBeLessThan(1);
    go(3);
    expect([f.t, w.t, o.t]).toEqual([0, 0, 1]);
  });

  it("a blind on a door swings along, goes up and down by itself and does not block the open way", () => {
    // hangs 3 cm in front of the leaf, 1 m high; raised it is 0.9 m higher
    const blind: DoorInfo = { name: "blind", open: 1, leaves: [{ i: 1, on: 0, keys: [[-0.4, 0.5, 0.03, 0, 0, 0, 1], [-0.4, 1.4, 0.03, 0, 0, 0, 1]], box: [0, 0, 0, 0.8, 1, 0.02], all: [0, 0, 0, 0.8, 1, 0.02], way: false }] };
    const d = new Doors([blind, door(0)]), [b, f] = d.list as [Doors["list"][number], Doors["list"][number]], go = (s: number): void => { for (let t = 0; t < s; t += 1 / 60) d.update(1 / 60, () => true); };
    const middle = (): number[] => new Vector3(0.4, 0.5, 0).applyMatrix4(b.leaves[0]!.now).toArray();
    const near = (want: number[]): void => middle().forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 5));
    near([0, 1.9, 0.03]);
    d.toggle(b);
    go(2);
    near([0, 1, 0.03]);
    expect(d.aim(new Ray(new Vector3(0, 1, 2), new Vector3(0, 0, -1)), house())).toBe(b);
    expect([...d.solid()], "only the door is in the way").toHaveLength(1);
    d.toggle(f);
    go(2);
    near([-0.53, 1, 0.5]);      // on the side of the leaf that looked into the room
    expect([...d.solid()]).toHaveLength(0);
    d.toggle(b);
    go(2);
    near([-0.53, 1.9, 0.5]);
  });

  it("does not catch a person who stands in the doorway while it shuts", () => {
    const d = new Doors([door(1)]), p = new Player(house(), new Vector3(0, 0, 0.1), () => d.solid());
    d.toggle(d.list[0]!);
    walk(p, d, 2, 0);
    expect(p.feet.z).toBeCloseTo(0.1, 2);
    expect([...d.solid()]).toHaveLength(0);
    walk(p, d, 1.5, 1);
    expect(p.feet.z).toBeGreaterThan(1);
    expect([...d.solid()], "shut for good once the person is out").toHaveLength(1);
  });

  it("keeps furniture in the way once it is unfolded, but not on top of a person", () => {
    // a sofa bed: 1 m deep at z = 2..3, folded out it reaches to z = 1
    const bed: DoorInfo = { name: "bed", open: 0, leaves: [{ i: 0, stays: true, keys: [[-1, 0, 2, 0, 0, 0, 1], [-1, 0, 1, 0, 0, 0, 1]], box: [0, 0, 0, 2, 0.8, 1], all: [0, 0, 0, 2, 0.8, 1], way: false }] };
    const d = new Doors([bed]), p = new Player(house(), new Vector3(0, 0, 0.4), () => d.solid());
    d.toggle(d.list[0]!);
    walk(p, d, 3, 0);
    walk(p, d, 2, 1);
    expect(p.feet.z, "stopped by the foot of the bed").toBeLessThan(1);
    const q = new Player(house(), new Vector3(0, 0, 1.5), () => e.solid()), e = new Doors([bed]);
    e.toggle(e.list[0]!);
    walk(q, e, 3, 0);
    expect([...e.solid()], "somebody stands there").toHaveLength(0);
    walk(q, e, 1.5, -1);
    expect([...e.solid()]).toHaveLength(1);
  });

  it("knows only the doors of the layout that is shown, and keeps them as they were left", () => {
    const d = new Doors([{ ...door(0), layout: 1 }]), p = new Player(house(), new Vector3(0, 0, -2), () => d.solid()), ray = new Ray(new Vector3(0, 1.6, -2), new Vector3(0, -0.4, 2).normalize());
    expect([...d.solid()]).toHaveLength(0);
    expect(d.aim(ray, house())).toBeNull();
    d.show(1);
    expect(d.aim(ray, house())?.name).toBe("door");
    walk(p, d, 3, 1);
    expect(p.feet.z, "shut").toBeLessThan(-0.2);
    d.toggle(d.list[0]!);
    walk(p, d, 2, 0);
    d.show(0);
    d.show(1);
    expect(d.list[0]!.t, "still open").toBe(1);
    expect([...d.solid()]).toHaveLength(0);
  });

  it("takes the blind in front of a door, although the handle of the door sticks out further", () => {
    const leaf = door(0).leaves[0]!, glazed: DoorInfo = { ...door(0), leaves: [{ ...leaf, all: [0, 0, -0.09, 1, 2, 0.09] }] };
    // 4 cm in front of the door; raised, its lowest 10 cm still show at the top
    const blind = (open: number): DoorInfo => ({ name: "blind", open, leaves: [{ i: 1, keys: [[-0.4, 0.1, -0.05, 0, 0, 0, 1], [-0.4, 1.8, -0.05, 0, 0, 0, 1]], box: [0, 0, 0, 0.7, 1.8, 0.01], all: [0, 0, 0, 0.7, 1.8, 0.01], way: false }] });
    const aim = (d: Doors, x: number, y: number): string | undefined => d.aim(new Ray(new Vector3(x, y, -2), new Vector3(0, 0, 1)), house())?.name;
    const down = new Doors([glazed, blind(0)]), up = new Doors([glazed, blind(1)]);
    expect(aim(down, 0, 1)).toBe("blind");
    expect(aim(down, 0.42, 1), "beside the blind, where the handle is").toBe("door");
    expect(aim(up, 0, 1)).toBe("door");
    expect(aim(up, 0, 1.9)).toBe("blind");
  });

  it("finds what a ray points at, but not through a wall or from far away", () => {
    const d = new Doors([door(0), drawer]), w = house(), aim = (from: number[], to: number[]): string | null => {
      const a = new Vector3(...(from as [number, number, number])), b = new Vector3(...(to as [number, number, number]));
      return d.aim(new Ray(a, b.sub(a).normalize()), w)?.name ?? null;
    };
    expect(aim([0, 1.6, -2], [0, 1.2, 0])).toBe("door");
    expect(aim([0, 1.6, -8], [0, 1.2, 0]), "too far").toBeNull();
    expect(aim([4, 1.6, 5], [4, 1.15, 3.32])).toBe("drawer");
    expect(aim([4, 1.6, -2], [4, 1.15, 3.32]), "behind the wall").toBeNull();
    expect(aim([0, 1.6, -2], [-3, 1.2, 0])).toBeNull();
  });

  it("shuts an open cupboard by its inside, but leaves an open doorway alone", () => {
    const d = new Doors([door(1), { ...drawer, open: 1, leaves: [{ ...drawer.leaves[0]!, keys: [[3.5, 1, 3.3, 0, 0, 0, 1], [3.5, 1, 3.3, 0, -S, 0, S]] }] }]), w = house();
    expect(d.aim(new Ray(new Vector3(0, 1.6, -2), new Vector3(0, -0.1, 1).normalize()), w)).toBeNull();
    expect(d.aim(new Ray(new Vector3(4.2, 1.2, 5), new Vector3(0, 0, -1)), w)?.name).toBe("drawer");
  });

  it("reaches the inside of an open cupboard even if another door lies behind the wall", () => {
    const open: DoorInfo = { ...drawer, open: 1, leaves: [{ ...drawer.leaves[0]!, keys: [[3.5, 1, 3.3, 0, 0, 0, 1], [3.5, 1, 3.3, 0, -S, 0, S]] }] };
    const behind: DoorInfo = { name: "behind", open: 0, leaves: [{ i: 2, keys: [[3.5, 0, 1, 0, 0, 0, 1], [3.5, 0, 1, 0, S, 0, S]], box: [0, 0, 0, 1, 2, 0.04], all: [0, 0, 0, 1, 2, 0.04], way: true }] };
    const d = new Doors([open, behind]);
    expect(d.aim(new Ray(new Vector3(4.2, 1.2, 5), new Vector3(0, 0, -1)), house())?.name).toBe("drawer");
  });

  it("does not reach through a thin wall, but finds a sliding door inside one", () => {
    const at = (z: number): Doors => new Doors([{ name: "x", open: 0, leaves: [{ i: 0, keys: [[-3, 0, z, 0, 0, 0, 1], [-2, 0, z, 0, 0, 0, 1]], box: [0, 0, 0, 1, 2, 0.03], all: [0, 0, 0, 1, 2, 0.03], way: true }] }]);
    const ray = new Ray(new Vector3(-2.5, 1.5, -2), new Vector3(0, 0, 1));
    expect(at(0.06).aim(ray, house()), "on the other side of 10 cm of wall").toBeNull();
    expect(at(-0.015).aim(ray, house())?.name, "in the middle of it").toBe("x");
  });

  it("has a bone for every leaf and keeps it in place", () => {
    const d = new Doors([door(1), drawer]);
    expect(d.skeleton!.bones).toHaveLength(2);
    const end = new Vector3(1, 0, 0).applyMatrix4(d.skeleton!.bones[0]!.matrixWorld);
    expect(end.x).toBeCloseTo(-0.5, 5);
    expect(end.z).toBeCloseTo(1, 5);
    expect(new Doors([]).skeleton).toBeNull();
  });
});
