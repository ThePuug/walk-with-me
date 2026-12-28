import { BoxGeometry, BufferAttribute, BufferGeometry, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, type Scene, ShaderMaterial, type Vector2, Vector3, type WebGLRenderer } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { describe, expect, it } from "vitest";
import { Doors } from "../src/doors";
import { lookOut, Mirrors, type Pane, sees } from "../src/mirrors";

// a pane 1.2 m wide and 0.8 m high, turned by 30 degrees and leaning a little
const normal = new Vector3(Math.sin(0.5), 0.1, Math.cos(0.5)).normalize(), up = new Vector3(0, 1, 0).addScaledVector(normal, -normal.y).normalize();
const pane: Pane = { normal, up: up.clone().multiplyScalar(0.8), right: new Vector3().crossVectors(normal, up).multiplyScalar(1.2), corner: new Vector3(2, 1, -3) };

describe("the camera behind a mirror", () => {
  it("shows every thing at the spot of the glass where a real mirror shows it", () => {
    const eye = pane.corner.clone().addScaledVector(pane.right, 0.3).addScaledVector(pane.up, 0.9).addScaledVector(normal, 1.7), cam = new PerspectiveCamera();
    for (const [s0, s1, t0, t1] of [[0, 1, 0, 1], [0.2, 0.7, 0.5, 0.9]] as const) {
      lookOut(cam, eye, pane, s0, s1, t0, t1);
      for (const [a, b, c] of [[0.5, 0.5, 2], [-2, 3, 5], [0.1, 0.9, 0.4]] as const) {
        const thing = pane.corner.clone().addScaledVector(pane.right, a).addScaledVector(pane.up, b).addScaledVector(normal, c);
        const image = thing.clone().addScaledVector(normal, -2 * c), way = image.clone().sub(eye);      // seen behind the glass, as far as the thing is in front
        const spot = eye.clone().addScaledVector(way, -1.7 / way.dot(normal)).sub(pane.corner);
        const s = spot.dot(pane.right) / pane.right.lengthSq(), t = spot.dot(pane.up) / pane.up.lengthSq(), p = thing.clone().project(cam);
        expect(s0 + ((p.x + 1) / 2) * (s1 - s0)).toBeCloseTo(s, 5);
        expect(t0 + ((p.y + 1) / 2) * (t1 - t0)).toBeCloseTo(t, 5);
        expect(p.z).toBeGreaterThan(-1);
        expect(p.z).toBeLessThan(1);
      }
    }
  });
  it("cuts off what is behind the glass", () => {
    const cam = new PerspectiveCamera();
    lookOut(cam, pane.corner.clone().addScaledVector(normal, 2), pane);
    expect(pane.corner.clone().addScaledVector(normal, -0.05).project(cam).z).toBeLessThan(-1);
  });
});

describe("which mirrors are drawn", () => {
  const glass = (x: number): Mesh => { const m = new Mesh(new PlaneGeometry(0.6, 1).translate(x, 1.5, 0), new MeshBasicMaterial()); m.updateMatrixWorld(); return m; };      // looks towards +z
  const wall = (z: number): BufferGeometry => new BoxGeometry(6, 6, 0.1).translate(0, 1.5, z).toNonIndexed();
  const shape = (...g: BufferGeometry[]): MeshBVH => new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(g.flatMap((q) => [...q.attributes.position!.array])), 3)));
  const walls = (...g: BufferGeometry[]): { walls: MeshBVH } => ({ walls: shape(...g) });
  const drawn: string[] = [], scene = { background: null, backgroundIntensity: 1 } as unknown as Scene;
  const renderer = { domElement: { height: 800 }, setRenderTarget: () => undefined, getClearAlpha: () => 1, getClearColor: () => undefined, setClearColor: () => undefined, render: () => drawn.push("x") } as unknown as WebGLRenderer;
  const look = (m: Mirrors, z: number, turn = 0): number => { const c = new PerspectiveCamera(60, 1.5, 0.05, 100); c.position.set(0, 1.6, z); c.rotation.y = turn; c.updateMatrixWorld(); drawn.length = 0; m.draw(renderer, scene, c); return drawn.length; };
  it("only those in view, in front of you, near, and not behind a wall", () => {
    const m = new Mirrors([glass(0)], walls(wall(-0.06)), true);
    expect(look(m, 2)).toBe(1);
    expect(look(m, 2, Math.PI), "with your back to it").toBe(0);
    expect(look(m, -2, Math.PI), "from behind").toBe(0);
    expect(look(m, 30), "far away").toBe(0);
    expect(look(new Mirrors([glass(0)], walls(wall(-0.06), wall(1)), true), 2), "a wall in between").toBe(0);
  });
  it("clear panes do not hide a mirror, frosted ones and shut doors do", () => {
    const pane_ = wall(1), from = new Vector3(0, 1.6, 2), to = new Vector3(0, 1.5, 0.02), leaf = { i: 0, keys: [[0, 0, 1.4, 0, 0, 0, 1], [3, 0, 1.4, 0, 0, 0, 1]], box: [-1, 0, -0.02, 1, 2.2, 0.02], all: [-1, 0, -0.02, 1, 2.2, 0.02], way: true };
    const all = shape(wall(-0.06), pane_), shut = (clear: boolean, open: number): Doors => new Doors([{ name: "door", open, leaves: [{ ...leaf, clear }] }]);
    expect(sees({ walls: all }, from, to)).toBe(false);
    expect(sees({ walls: all, panes: shape(pane_) }, from, to)).toBe(true);
    expect(sees({ walls: shape(wall(-0.06), pane_, wall(0.6)), panes: shape(pane_) }, from, to), "a wall behind the pane").toBe(false);
    expect(sees({ walls: shape(wall(-0.06)), doors: shut(false, 0) }, from, to)).toBe(false);
    expect(sees({ walls: shape(wall(-0.06)), doors: shut(true, 0) }, from, to), "a glass door").toBe(true);
    expect(sees({ walls: shape(wall(-0.06)), doors: shut(false, 1) }, from, to), "an open door").toBe(true);
  });
  it("puts each spot of the picture on the right spot of the glass, also when only a part is on the screen", () => {
    const g = glass(0), shots: Matrix4[] = [], size: { x: number; y: number }[] = [];
    const shot = { ...renderer, setRenderTarget: (t: { viewport: { z: number; w: number } } | null) => t && size.push({ x: t.viewport.z, y: t.viewport.w }), render: (_: Scene, c: PerspectiveCamera) => shots.push(new Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)) } as unknown as WebGLRenderer;
    const c = new PerspectiveCamera(40, 1, 0.05, 100);
    c.position.set(0.35, 1.9, 0.6);
    c.updateMatrixWorld();
    new Mirrors([g], walls(wall(-0.06)), true).draw(shot, scene, c);
    const u = (g.material as ShaderMaterial).uniforms, from = u.from!.value as Vector2, scale = u.scale!.value as Vector2;
    const wide = size[0]!.x / 1024 / scale.x, high = size[0]!.y / 1024 / scale.y, side = (n: string): Vector3 => u[n]!.value as Vector3;
    expect(Math.max(wide, high), "a part only").toBeLessThan(0.5);
    for (const [a, b] of [[0.1, 0.1], [0.9, 0.9], [0.3, 0.8]].map(([p, q]) => [from.x + p! * wide, from.y + q! * high] as const)) {
      const at = side("corner").clone().addScaledVector(side("right"), a).addScaledVector(side("up"), b);
      const drawnAt = at.clone().applyMatrix4(shots[0]!);          // 0..1 of the part that was drawn, on a target of 1024 pixels
      expect((a - from.x) * scale.x).toBeCloseTo((((drawnAt.x + 1) / 2) * size[0]!.x) / 1024, 4);
      expect((b - from.y) * scale.y).toBeCloseTo((((drawnAt.y + 1) / 2) * size[0]!.y) / 1024, 4);
    }
  });
  it("follows a pane that hangs on a door", () => {
    const g = glass(0), seen: Vector3[] = [], shot = { ...renderer, render: (_: Scene, c: PerspectiveCamera) => seen.push(new Vector3().setFromMatrixPosition(c.matrixWorld)) } as unknown as WebGLRenderer;
    const m = new Mirrors([g], walls(wall(-9)), true), c = new PerspectiveCamera(80, 1.5, 0.05, 100), turn = new Matrix4().makeRotationY(-0.6);
    c.position.set(0, 1.6, 2);
    c.updateMatrixWorld();
    m.draw(shot, scene, c);
    g.matrixAutoUpdate = false;
    g.matrixWorld.copy(turn);
    m.draw(shot, scene, c);
    const n = new Vector3(0, 0, 1).applyMatrix4(turn), want = c.position.clone().addScaledVector(n, -2 * c.position.dot(n));
    expect(seen[0]!.distanceTo(new Vector3(0, 1.6, -2))).toBeLessThan(1e-6);
    expect(seen[1]!.distanceTo(want)).toBeLessThan(1e-6);
  });
  it("three at most, and fewer when the phone is slow", () => {
    const m = new Mirrors([-1.6, -0.8, 0, 0.8, 1.6].map(glass), walls(wall(-0.06)), true);
    expect(look(m, 3)).toBe(3);
    expect(m.shown).toBe(3);
    expect(m.ease()).toBe(true);
    expect(look(m, 3)).toBe(1);
    while (m.ease()) look(m, 3);
    expect(look(m, 3)).toBe(0);
    m.restore();
    expect(look(m, 3)).toBe(3);
  });
  it("two doors side by side share one reflection without a break, until one of them opens", () => {
    const a = glass(-0.353), b = glass(0.353), far = glass(1.5), shots: Matrix4[] = [], size: { x: number; y: number }[] = [];
    const shot = { ...renderer, setRenderTarget: (t: { viewport: { z: number; w: number } } | null) => t && size.push({ x: t.viewport.z, y: t.viewport.w }), render: (_: Scene, c: PerspectiveCamera) => shots.push(new Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)) } as unknown as WebGLRenderer;
    const m = new Mirrors([a, b, far], walls(wall(-0.06)), true), c = new PerspectiveCamera(70, 1.5, 0.05, 100);
    c.position.set(0.2, 1.6, 2);
    c.updateMatrixWorld();
    m.draw(shot, scene, c);
    expect(m.shown, "the pair and the one further away").toBe(2);
    expect((a.material as ShaderMaterial).uniforms.map!.value).toBe((b.material as ShaderMaterial).uniforms.map!.value);
    for (const g of [a, b]) for (const [p, q] of [[0, 0], [1, 1], [0.3, 0.8]] as const) {      // each spot of both panes shows what the one camera sees there
      const u = (g.material as ShaderMaterial).uniforms, side = (n: string): Vector3 => u[n]!.value as Vector3, from = u.from!.value as Vector2, scale = u.scale!.value as Vector2;
      const drawnAt = side("corner").clone().addScaledVector(side("right"), p).addScaledVector(side("up"), q).applyMatrix4(shots[0]!);
      expect((p - from.x) * scale.x).toBeCloseTo((((drawnAt.x + 1) / 2) * size[0]!.x) / 1024, 4);
      expect((q - from.y) * scale.y).toBeCloseTo((((drawnAt.y + 1) / 2) * size[0]!.y) / 1024, 4);
    }
    while (m.limit > 1) m.ease();
    m.draw(shot, scene, c);
    expect([a, b].every((g) => g.material instanceof ShaderMaterial), "both or none on a slow phone").toBe(true);
    m.restore();
    b.matrixAutoUpdate = false;
    b.matrixWorld.makeRotationY(-0.2);
    m.draw(shot, scene, c);
    expect(m.shown, "one door open").toBe(3);
  });
  it("measures a pane that is stored in units of its own", () => {
    const g = glass(0), views: number[][] = [], at = new Vector3(0.7, 1.2, 2);
    const shot = { ...renderer, render: (_: Scene, c: PerspectiveCamera) => views.push([...c.projectionMatrix.elements, ...c.matrixWorld.elements]) } as unknown as WebGLRenderer;
    const small = glass(0);
    small.geometry.scale(0.25, 0.25, 0.25);
    small.scale.setScalar(4);
    small.updateMatrixWorld();
    for (const q of [g, small]) { const c = new PerspectiveCamera(60, 1.5, 0.05, 100); c.position.copy(at); c.updateMatrixWorld(); new Mirrors([q], walls(wall(-0.06)), true).draw(shot, scene, c); }
    expect(views).toHaveLength(2);
    views[0]!.forEach((v, i) => expect(views[1]![i]).toBeCloseTo(v, 4));
  });
  it("gives the glass its still picture back", () => {
    const g = glass(0), still = g.material, m = new Mirrors([g], walls(wall(-0.06)), true);
    look(m, 2);
    expect(g.material).not.toBe(still);
    look(m, 2, Math.PI);
    expect(g.material).toBe(still);
  });
});
