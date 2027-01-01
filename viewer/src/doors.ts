import { Bone, Box3, BufferAttribute, Matrix4, Mesh, Quaternion, Ray, Skeleton, SkinnedMesh, Vector3 } from "three";
import { ExtendedTriangle, type MeshBVH } from "three-mesh-bvh";

/** Written by export/stage3.py. A door is everything that one property `open` moves; a leaf is one stiff part of it. */
export interface LeafInfo {
  /** Number of the leaf, as stored with every point of the model. */
  i: number;
  /** Places on the way from shut to open: x, y, z and a quaternion. */
  keys: number[][];
  /** The leaf itself in its own coordinates: lower corner, upper corner. `all` includes the handles. */
  box: number[];
  all: number[];
  /** Free room on both sides: a way through, not the front of a cupboard. */
  way: boolean;
  /** Has a clear pane: one can look through it when it is shut. */
  clear?: boolean;
  /** Furniture that is also in the way when it is open: a sofa bed. */
  stays?: boolean;
  /** Number of the leaf it hangs on: a blind on a balcony door. Its `keys` are for that one shut. */
  on?: number;
}
export interface DoorInfo { name: string; open: number; leaves: LeafInfo[]; /** Only there in this layout; without it, in all of them. */ layout?: number }

/** Something a person bumps into: triangles in world coordinates with a box around them. */
export interface Block { box: Box3; triangles: ExtendedTriangle[] }

interface Leaf extends Block { info: LeafInfo; now: Matrix4; shut: Matrix4; reach: Box3; /** Without the handles. */ front: Box3; solid: boolean; /** Where it is in the way when open, and whether it is now. */ far: Block | null; farSolid: boolean; /** The leaf it hangs on, and the way back from where that one is when shut. */ on: Leaf | null; home: Matrix4 }
interface Door { name: string; leaves: Leaf[]; layout?: number; /** Belongs to a layout that is not shown. */ gone: boolean; /** 0 shut .. 1 open, on its way to `goal`. */ t: number; goal: number; seconds: number; /** Drawers that come out through this door: they go in before it shuts. */ behind: Door[]; /** Hang on this one and move along. */ riders: Door[] }

const REACH = 5;                                      // metres
const HANDLE = 0.1;                                   // a hit on the outline with the handles counts as this much further away: a blind hangs between a door and the end of its handle
const HIDDEN = 0.06;                                  // a leaf this far behind a surface still counts: sliding doors stand inside the wall
const SIDES = [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]] as const;
const box3 = (b: number[]): Box3 => new Box3(new Vector3(b[0], b[1], b[2]), new Vector3(b[3], b[4], b[5]));
const corners = (b: Box3): Vector3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => new Vector3(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z));

const block = (box: Box3, place: Matrix4): Block => {
  const p = corners(box).map((v) => v.applyMatrix4(place));
  return { box: new Box3().setFromPoints(p), triangles: SIDES.map(([a, b, c]) => { const t = new ExtendedTriangle(p[a], p[b], p[c]); t.needsUpdate = true; return t; }) };
};

const pa = new Vector3(), pb = new Vector3(), qa = new Quaternion(), qb = new Quaternion(), ONE = new Vector3(1, 1, 1);
/** Where a leaf is when its door is open by t (0..1). */
export function placeOf(keys: number[][], t: number, out: Matrix4): Matrix4 {
  const n = keys.length - 1, k = Math.min(Math.floor(t * n), Math.max(0, n - 1)), a = keys[k]!, b = keys[Math.min(k + 1, n)]!, f = n ? t * n - k : 0;
  pa.fromArray(a).lerp(pb.fromArray(b), f);
  qa.fromArray(a, 3).slerp(qb.fromArray(b, 3), f);
  return out.compose(pa, qa, ONE);
}

const inner = new Box3();
/** Do both share more than a centimetre in every direction? */
const share = (a: Box3, b: Box3): boolean => { inner.copy(a).intersect(b); return inner.max.x - inner.min.x > 0.01 && inner.max.y - inner.min.y > 0.01 && inner.max.z - inner.min.z > 0.01; };
/** Is e a drawer behind door d: does it slide out level, and run into the door if that is shut? */
function comesThrough(e: Door, d: Door): boolean {
  return e.leaves.some(({ info: { keys, box, way, stays, on }, box: home }) => {
    const a = keys[0]!, z = keys[keys.length - 1]!;
    if (way || stays || on !== undefined || Math.abs(z[1]! - a[1]!) > 0.01 || keys.some((k) => k.slice(3).some((q, i) => Math.abs(q - a[3 + i]!) > 1e-3))) return false;
    const path = block(box3(box), placeOf(keys, 1, new Matrix4())).box.union(home);
    return d.leaves.some((l) => share(path, l.box) && !share(home, l.box));
  });
}

/** All doors, cupboards and drawers of a model. No rendering in here except for the bones, so it can be tested alone. */
export class Doors {
  readonly list: Door[];
  /** One bone per leaf: a single mesh per material can then show every leaf in its own place. */
  readonly skeleton: Skeleton | null;
  private readonly bones: Bone[] = [];
  private readonly loose: { mesh: Mesh; leaf: Leaf; home: Matrix4 }[] = [];
  private readonly ray = new Ray();
  private readonly back = new Matrix4();
  private readonly hit = new Vector3();

  constructor(info: DoorInfo[]) {
    this.list = info.map((d) => {
      const leaves = d.leaves.map((l): Leaf => {
        const shut = placeOf(l.keys, 0, new Matrix4());
        return { info: l, now: new Matrix4(), shut, reach: box3(l.all).expandByScalar(0.015), front: box3(l.box).expandByScalar(0.015), solid: false, ...block(box3(l.box), shut), far: l.stays ? block(box3(l.box), placeOf(l.keys, 1, new Matrix4())) : null, farSolid: false, on: null, home: shut.clone().invert() };
      });
      // the outer edge moves at about walking speed
      const way = Math.max(...leaves.map((l) => { const end = placeOf(l.info.keys, 1, new Matrix4()); return Math.max(...corners(box3(l.info.box)).map((v) => v.clone().applyMatrix4(l.shut).distanceTo(v.clone().applyMatrix4(end)))); }));
      return { name: d.name, leaves, ...(d.layout === undefined ? {} : { layout: d.layout }), gone: (d.layout ?? 0) !== 0, t: d.open, goal: d.open, seconds: Math.min(2.4, Math.max(0.45, way / (leaves.some((l) => l.info.stays) ? 0.5 : 1.7))), behind: [], riders: [] };
    });
    for (const d of this.list) for (const l of d.leaves) if (l.info.on !== undefined) {
      const door = this.list.find((e) => e.leaves.some((q) => q.info.i === l.info.on));
      if (!door || door === d) continue;
      l.on = door.leaves.find((q) => q.info.i === l.info.on)!;
      if (!door.riders.includes(d)) door.riders.push(d);
    }
    for (const d of this.list) d.behind = this.list.filter((e) => e !== d && (e.layout ?? d.layout) === (d.layout ?? e.layout) && comesThrough(e, d));
    const count = Math.max(-1, ...info.flatMap((d) => d.leaves.map((l) => l.i))) + 1;
    for (let i = 0; i < count; i++) this.bones.push(Object.assign(new Bone(), { matrixAutoUpdate: false }));
    this.skeleton = count ? new Skeleton(this.bones, this.bones.map(() => new Matrix4())) : null;
    for (const d of this.list) { this.move(d); for (const l of d.leaves) { l.solid = !d.gone && d.t === 0 && !l.on; l.farSolid = !d.gone && d.t === 1 && l.far !== null; } }
  }

  /** Turns a mesh whose points carry the number of their leaf into one that follows the doors. */
  follow(o: Mesh): SkinnedMesh {
    const g = o.geometry, leaf = g.getAttribute("_leaf"), n = leaf.count, index = new Uint16Array(n * 4), weight = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { index[i * 4] = Math.round(leaf.getX(i)); weight[i * 4] = 255; }
    g.setAttribute("skinIndex", new BufferAttribute(index, 4)).setAttribute("skinWeight", new BufferAttribute(weight, 4, true)).deleteAttribute("_leaf");
    const s = new SkinnedMesh(g, o.material);
    s.name = o.name;
    s.matrixAutoUpdate = false;
    s.matrix.copy(o.matrixWorld);
    s.matrixWorld.copy(o.matrixWorld);
    s.bind(this.skeleton!, o.matrixWorld);
    s.frustumCulled = false;                           // its points are all over the house
    return s;
  }

  /** A mesh of its own that hangs on a leaf: mirrors. */
  carry(mesh: Mesh, leaf: number): void {
    const l = this.list.flatMap((d) => d.leaves).find((x) => x.info.i === leaf);
    if (!l) return;
    this.loose.push({ mesh, leaf: l, home: mesh.matrixWorld.clone() });
    this.hang();
  }

  /** Middle of all leaves, for things that need one place. */
  centre(out: Vector3): Vector3 {
    const all = this.list.flatMap((d) => d.leaves);
    out.set(0, 0, 0);
    for (const l of all) out.add(this.hit.setFromMatrixPosition(l.shut));
    return out.multiplyScalar(1 / Math.max(1, all.length));
  }

  /** Another layout: its cupboards are there, those of the other one are not. They stay open or shut as they were left. */
  show(layout: number): void {
    for (const d of this.list) { d.gone = (d.layout ?? layout) !== layout; for (const l of d.leaves) { l.solid = !d.gone && d.t === 0 && d.goal === 0 && !l.on; l.farSolid = !d.gone && d.t === 1 && d.goal === 1 && l.far !== null; } }
  }

  toggle(d: Door): void {
    d.goal = d.goal > 0.5 ? 0 : 1;
    if (d.goal === 0) for (const e of d.behind) e.goal = 0;
    else for (const f of this.list) if (f.behind.includes(d)) f.goal = 1;
  }

  /** Moves what is on its way. `clear` tells whether nobody stands in a leaf that has just been shut. */
  update(dt: number, clear: (b: Block) => boolean): void {
    let moved = false;
    for (const d of this.list) {
      if (d.gone) continue;
      if (d.t !== d.goal && !(d.goal === 0 && d.behind.some((e) => !e.gone && e.t > 0))) {
        d.t = d.goal > d.t ? Math.min(d.goal, d.t + dt / d.seconds) : Math.max(d.goal, d.t - dt / d.seconds);
        this.move(d);
        moved = true;
      }
      for (const l of d.leaves) {
        l.solid = d.t === 0 && d.goal === 0 && !l.on && (l.solid || clear(l));      // the door behind a blind is in the way, not the blind
        l.farSolid = l.far !== null && d.t === 1 && d.goal === 1 && (l.farSolid || clear(l.far));
      }
    }
    if (moved) this.hang();
  }

  /** Metres from this point to the nearest leaf, wherever that stands now; no more than `most`. */
  distance(from: Vector3, most: number): number {
    for (const d of this.list) if (!d.gone) for (const l of d.leaves) most = Math.min(most, l.reach.distanceToPoint(this.hit.copy(from).applyMatrix4(this.back.copy(l.now).invert())));
    return most;
  }

  /** What is shut stands in the way; whatever is open or moving lets people pass, except for furniture like a sofa bed once it is unfolded. */
  *solid(): Generator<Block> { for (const d of this.list) for (const l of d.leaves) { if (l.solid) yield l; if (l.farSolid) yield l.far!; } }

  /** The door a ray points at, unless a wall is in between. */
  aim(ray: Ray, walls: MeshBVH): Door | null {
    const wall = walls.raycastFirst(ray, 2);
    const far = Math.min(REACH, wall ? wall.distance + HIDDEN : Infinity);
    let best: Door | null = null, nearest = Infinity;
    const test = (d: Door, place: Matrix4, box: Box3, more = 0): void => {
      this.ray.copy(ray).applyMatrix4(this.back.copy(place).invert());
      const p = this.ray.intersectBox(box, this.hit);
      if (!p) return;
      const at = p.distanceTo(this.ray.origin);
      if (at < far && at + more < nearest) { nearest = at + more; best = d; }
    };
    for (const d of this.list) if (!d.gone) for (const l of d.leaves) { test(d, l.now, l.front); test(d, l.now, l.reach, HANDLE); }
    // an open cupboard also closes by a tap on its inside; an open doorway does not, you look through it
    if (!best) for (const d of this.list) if (!d.gone && d.goal > 0.5 && !d.leaves.some((l) => l.info.way || l.on)) for (const l of d.leaves) test(d, l.shut, l.reach);
    return best;
  }

  /** How far one can see along a ray before a leaf is in the way, one that has a clear pane not counted. */
  hides(ray: Ray): number {
    let most = Infinity;
    for (const d of this.list) if (!d.gone) for (const l of d.leaves) if (!l.info.clear) {
      this.ray.copy(ray).applyMatrix4(this.back.copy(l.now).invert());
      if (this.ray.intersectBox(l.front, this.hit)) most = Math.min(most, this.hit.distanceTo(this.ray.origin));
    }
    return most;
  }

  private move(d: Door): void {
    const t = d.t * d.t * (3 - 2 * d.t);              // starts and stops gently
    for (const l of d.leaves) {
      placeOf(l.info.keys, t, l.now);
      if (l.on) l.now.premultiply(this.back.multiplyMatrices(l.on.now, l.on.home));
      this.bones[l.info.i]!.matrixWorld.copy(l.now);
    }
    for (const r of d.riders) this.move(r);
  }

  private hang(): void { for (const { mesh, leaf, home } of this.loose) { mesh.matrix.multiplyMatrices(leaf.now, home); mesh.matrixWorld.copy(mesh.matrix); } }

  dispose(): void { this.skeleton?.dispose(); }
}
