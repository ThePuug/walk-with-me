// Walks through a finished model by itself and tells which rooms can be reached from the start point.
// npx vite-node is not needed: run through vitest, see tests/models.test.ts
import { readFileSync } from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { Block, DoorInfo } from "../src/doors";
import type { LampInfo } from "../src/lamps";
import { Player } from "../src/player";

/** layout: which one, where a room is there twice. */
export async function collision(file: string, layout = 0): Promise<{ bvh: MeshBVH; spawn: Vector3; triangles: number; doors: DoorInfo[]; lamps: LampInfo | undefined; layouts: number }> {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const doc = await io.readBinary(new Uint8Array(readFileSync(file)));
  const out: number[] = [], v = new Vector3(), m = new Matrix4();
  let spawn = new Vector3(), layouts = 1;
  for (const n of doc.getRoot().listNodes()) {
    if (n.getName() === "spawn") spawn = new Vector3(...n.getWorldTranslation());
    if (!n.getName().startsWith("collider_")) continue;
    const own = /layout(\d)/.exec(n.getName())?.[1];
    if (own) layouts = Math.max(layouts, Number(own) + 1);
    if (own && Number(own) !== layout) continue;
    m.fromArray(n.getWorldMatrix());
    for (const p of n.getMesh()!.listPrimitives()) {
      const a = p.getAttribute("POSITION")!, ix = p.getIndices()!, e: number[] = [];
      for (let i = 0; i < ix.getCount(); i++) { a.getElement(ix.getScalar(i), e); v.fromArray(e).applyMatrix4(m); out.push(v.x, v.y, v.z); }
    }
  }
  const g = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(out), 3));
  return { bvh: new MeshBVH(g, { maxDepth: 64 }), spawn, triangles: out.length / 9, layouts,
    lamps: (doc.getRoot().getDefaultScene()?.getExtras() as { lamps?: LampInfo } | undefined)?.lamps,
    doors: (((doc.getRoot().getDefaultScene()?.getExtras() ?? {}) as { doors?: DoorInfo[] }).doors ?? []).filter((d) => (d.layout ?? layout) === layout).map(({ layout: _, ...d }) => d) };
}

/** Searches on foot from the start, on a grid of `cell` metres, until every goal (Blender metres) was within reach. */
export function reachable(bvh: MeshBVH, spawn: Vector3, goals: Vector3[], blocks: () => Iterable<Block> = () => [], cell = 0.35, limit = 60000): { spots: number; missing: number[] } {
  const p = new Player(bvh, spawn, blocks), seen = new Map<string, Vector3>(), key = (v: Vector3) => `${Math.round(v.x / cell)},${Math.round(v.y / 0.9)},${Math.round(v.z / cell)}`;
  const queue = [p.feet.clone()], open = new Set(goals.keys());
  // near is not enough: with a wall in between, the goal lies in the next room
  const ray = new Ray(), free = (v: Vector3, g: Vector3): boolean => {
    const d = Math.hypot(v.x - g.x, -v.z - g.y);
    if (d < 0.05) return true;
    return [0.5, 1.2].every((h) => { ray.origin.set(v.x, v.y + h, v.z); ray.direction.set(g.x - v.x, 0, -g.y - v.z).normalize(); return (bvh.raycastFirst(ray, DoubleSide)?.distance ?? Infinity) > d; });
  };
  const visit = (v: Vector3): void => { for (const i of open) { const g = goals[i]!; if (Math.hypot(v.x - g.x, -v.z - g.y) < 0.7 && Math.abs(v.y - g.z) < 1 && free(v, g)) open.delete(i); } };
  visit(p.feet);
  seen.set(key(p.feet), p.feet.clone());
  // a house with a large garden has tens of thousands of spots: every other step goes on where a goal is nearest, the rest in the order they were found
  const next = (greedy: boolean): Vector3 => {
    let best = 0;
    if (greedy) {
      let least = Infinity;
      queue.forEach((v, i) => { for (const g of open) { const q = goals[g]!, d = Math.hypot(v.x - q.x, -v.z - q.y) + 4 * Math.abs(v.y - q.z); if (d < least) { least = d; best = i; } } });
    }
    return queue.splice(best, 1)[0]!;
  };
  for (let turn = 0; queue.length && open.size && seen.size < limit; turn++) {
    const from = next(turn % 2 === 0);
    for (let d = 0; d < 8; d++) {
      const a = (d * Math.PI) / 4;
      p.place(from.x, from.y, from.z);
      const was = p.respawns;
      for (let t = 0; t < 0.42; t += 1 / 60) p.update(1 / 60, { x: Math.cos(a), z: Math.sin(a) });
      if (p.respawns !== was) continue;
      for (let t = 0; t < 1 && !p.grounded; t += 1 / 60) p.update(1 / 60, { x: 0, z: 0 });
      const k = key(p.feet);
      if (!p.grounded || seen.has(k)) continue;
      const at = p.feet.clone();
      seen.set(k, at);
      visit(at);
      queue.push(at);
    }
  }
  return { spots: seen.size, missing: [...open] };
}
