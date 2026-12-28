import { BoxGeometry, BufferAttribute, BufferGeometry, Mesh, PlaneGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { describe, expect, it } from "vitest";
import { BODY, Player, worldPositions } from "../src/player";

/** Box from its corner points, in metres; y is up. */
function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Mesh {
  const m = new Mesh(new BoxGeometry(x1 - x0, y1 - y0, z1 - z0));
  m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  m.updateMatrixWorld(true);
  return m;
}
function world(parts: Mesh[], spawn = new Vector3(0, 0, 0)): Player {
  return new Player(new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(worldPositions(parts), 3))), spawn);
}
/** Walks for some seconds at 60 pictures a second. */
function walk(p: Player, seconds: number, x: number, z: number, dt = 1 / 60): void {
  for (let t = 0; t < seconds - 1e-9; t += dt) p.update(dt, { x, z });
}
const floor = () => box(-20, 20, -0.2, 0, -20, 20);

describe("walking", () => {
  it("covers 1.6 m a second and no more on the diagonal", () => {
    const p = world([floor()]);
    walk(p, 1, 0, -1);
    const a = p.feet.clone();
    walk(p, 2, 0, -1);
    expect(a.distanceTo(p.feet) / 2).toBeCloseTo(1.6, 1);
    const q = world([floor()]);
    walk(q, 1, 1, 1);
    const b = q.feet.clone();
    walk(q, 2, 1, 1);
    expect(b.distanceTo(q.feet) / 2).toBeCloseTo(1.6, 1);
  });
  it("goes equally far at 20 and at 120 pictures a second", () => {
    const far = [20, 60, 120].map((hz) => { const p = world([floor()]); walk(p, 3, 1, 0, 1 / hz); return p.feet.x; });
    expect(Math.max(...far) - Math.min(...far)).toBeLessThan(0.1);
  });
  it("stops soon after the thumb is lifted", () => {
    const p = world([floor()]);
    walk(p, 1, 1, 0);
    const x = p.feet.x;
    walk(p, 1, 0, 0);
    expect(p.feet.x - x).toBeLessThan(0.2);
  });
});

describe("walls", () => {
  it("cannot be walked through, not even a thin one after a long pause", () => {
    const p = world([floor(), box(2, 2.02, 0, 3, -20, 20)]);
    walk(p, 4, 1, 0);
    expect(p.feet.x).toBeLessThanOrEqual(2 - BODY.radius + 0.01);
    for (let i = 0; i < 20; i++) p.update(2, { x: 1, z: 0 });
    expect(p.feet.x).toBeLessThan(2);
  });
  it("let you slide along them", () => {
    const p = world([floor(), box(1, 1.2, 0, 3, -20, 20)]);
    walk(p, 3, 1, -1);
    expect(p.feet.x).toBeLessThan(0.8);
    expect(p.feet.z).toBeLessThan(-2.5);
  });
  it("hold in an inner corner", () => {
    const p = world([floor(), box(1, 1.2, 0, 3, -20, 20), box(-20, 20, 0, 3, -1.2, -1)]);
    walk(p, 4, 1, -1);
    expect(p.feet.x).toBeLessThan(0.8);
    expect(p.feet.z).toBeGreaterThan(-0.8);
  });
  it("leave a 65 cm doorway passable", () => {
    const p = world([floor(), box(-20, -0.325, 0, 3, -2.1, -2), box(0.325, 20, 0, 3, -2.1, -2)]);
    walk(p, 3, 0, -1);
    expect(p.feet.z).toBeLessThan(-3);
  });
  it("include low ceilings", () => {
    const p = world([floor(), box(1, 5, 1.4, 1.6, -5, 5)]);
    walk(p, 3, 1, 0);
    expect(p.feet.x).toBeLessThan(1);
  });
});

describe("heights", () => {
  const stairs = (n: number, rise: number, run: number) => Array.from({ length: n }, (_, i) => box(1 + i * run, 1 + n * run + 3, i * rise, (i + 1) * rise, -1, 1));
  it("climbs a normal staircase and comes down again", () => {
    const p = world([floor(), ...stairs(15, 0.18, 0.27)]);
    walk(p, 5, 1, 0);
    expect(p.feet.y).toBeCloseTo(2.7, 1);
    walk(p, 6, -1, 0);
    expect(p.feet.y).toBeCloseTo(0, 1);
    expect(p.grounded).toBe(true);
  });
  it("steps over a door sill but not onto a table", () => {
    const sill = world([floor(), box(1, 1.3, 0, 0.16, -5, 5)]);
    walk(sill, 3, 1, 0);
    expect(sill.feet.x).toBeGreaterThan(2);
    const table = world([floor(), box(1, 2, 0, 0.75, -5, 5)]);
    walk(table, 3, 1, 0);
    expect(table.feet.x).toBeLessThan(1);
    expect(table.feet.y).toBeCloseTo(0, 2);
  });
  it("falls off an edge with gravity", () => {
    const p = world([box(-2, 1, 2.8, 3, -2, 2), floor()], new Vector3(0, 3, 0));
    expect(p.feet.y).toBeCloseTo(3, 2);
    walk(p, 1, 1, 0);
    walk(p, 0.3, 0, 0);
    expect(p.feet.y).toBeLessThan(2.95);
    walk(p, 1.5, 0, 0);
    expect(p.feet.y).toBeCloseTo(0, 2);
  });
  it("returns to the start after falling out of the model", () => {
    const slab = new Mesh(new PlaneGeometry(4, 4).rotateX(-Math.PI / 2));
    slab.updateMatrixWorld(true);
    const p = world([slab]);
    walk(p, 6, 1, 0);
    expect(p.respawns).toBeGreaterThan(0);
    expect(Math.abs(p.feet.x)).toBeLessThan(12);
    walk(p, 3, 0, 0);
    p.reset();
    walk(p, 0.5, 0, 0);
    expect(p.feet.x).toBeCloseTo(0, 5);
    expect(p.feet.y).toBeCloseTo(0, 3);
  });
  it("puts a start point that floats onto the floor", () => {
    expect(world([floor()], new Vector3(0, 0.8, 0)).feet.y).toBeCloseTo(0, 3);
  });
  it("steps aside when furniture appears where somebody stands, but not through a wall and not onto it", () => {
    const tree = (parts: Mesh[]): MeshBVH => new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(worldPositions(parts), 3)));
    // a wall right behind the back, a cupboard 60 cm deep in front of it, and a board to climb onto beside it
    const walls = [floor(), box(-5, 5, 0, 2.5, 0.3, 0.5)], cupboard = box(-1, 1, 0.1, 2.2, -0.4, 0.29), board = box(1, 1.6, 0, 0.3, -0.4, 0.29);
    const p = new Player(tree(walls), new Vector3(0, 0, 0));
    p.settle(tree(walls));
    expect(p.feet.length(), "free already: stays").toBeCloseTo(0, 5);
    p.bvh = tree([...walls, cupboard, board]);
    p.settle(tree(walls));
    expect(p.feet.z, "out of the cupboard, on this side of the wall").toBeLessThan(-0.6);
    expect(p.feet.y).toBeCloseTo(0, 3);
    expect(p.feet.length(), "the nearest free spot").toBeLessThan(0.8);
    expect(p.respawns).toBe(0);
  });
  it("stays when nothing has appeared, also leaning against a wall, and finds a spot from a door sill", () => {
    const tree = (parts: Mesh[]): MeshBVH => new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(worldPositions(parts), 3)));
    const room = tree([floor(), box(1, 1.2, 0, 3, -20, 20), box(-20, 20, 0, 3, -1.2, -1)]), p = new Player(room, new Vector3());
    for (const [x, z] of [[1, 0], [1, -1], [0.3, -1]] as const) {
      p.reset();
      walk(p, 3, x, z);
      const before = p.feet.clone();
      p.settle(room);
      expect(p.feet.distanceTo(before), `walked towards ${x}, ${z}`).toBeLessThan(1e-6);
    }
    // a sill 16 cm high whose upper edges are cut off at 45 degrees; the middle of the body is above that cut
    const sill = box(-0.1, 0.1, 0, 0.16, -5, 5), low = box(-0.16, 0.16, 0, 0.1, -5, 5), at = sill.geometry.attributes.position!;
    for (let i = 0; i < at.count; i++) if (at.getY(i) < 0) at.setX(i, at.getX(i) + Math.sign(at.getX(i)) * 0.16);
    const door = tree([floor(), sill, low]), cupboard = box(-0.35, 0.05, 0.1, 2.2, -0.5, 0.5), q = new Player(door, new Vector3(5, 0, 5));
    q.place(-0.17, 0.2, 0);
    const before = q.feet.clone();
    q.settle(door);
    expect(q.feet.distanceTo(before)).toBeLessThan(1e-6);
    q.bvh = tree([floor(), sill, low, cupboard]);
    q.settle(door);
    expect(q.feet.distanceTo(before), "steps aside, not back to the start").toBeLessThan(1);
    expect(q.feet.distanceTo(before)).toBeGreaterThan(0.2);
  });
});
