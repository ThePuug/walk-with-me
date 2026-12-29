import { Box3, Line3, Matrix4, Mesh, Ray, Vector3 } from "three";
import type { ExtendedTriangle, MeshBVH } from "three-mesh-bvh";
import type { Block } from "./doors";

/** Everything in metres and seconds. */
export const BODY = {
  eye: 1.65,
  height: 1.75,
  radius: 0.22,
  /** Highest step that is climbed without jumping: stairs, door sills, kerbs. */
  step: 0.38,
  speed: 1.6,
  gravity: 9.81,
  /** Ground steeper than this is a wall (cosine of about 50 degrees). */
  slope: 0.64,
};

const FIXED = 1 / 120;
const DOWN = new Vector3(0, -1, 0);

/**
 * A walking person: an upright capsule that hovers `step` above the floor, so stairs and sills need no special case.
 * The floor is found with rays, walls push the capsule out sideways. No rendering in here, so it can be tested alone.
 */
export class Player {
  readonly feet = new Vector3();
  readonly velocity = new Vector3();
  grounded = false;
  /** Smoothed height of the feet; steps feel like steps, not like jumps. */
  viewY = 0;
  respawns = 0;
  private readonly bounds = new Box3();
  private rest = 0;
  private readonly seg = new Line3();
  private readonly box = new Box3();
  private readonly ray = new Ray();
  private readonly tri = new Vector3();
  private readonly cap = new Vector3();
  private readonly push = new Vector3();
  private readonly nearest = { point: new Vector3(), distance: 0, faceIndex: 0 };

  /** blocks: what stands in the way for the time being, besides the walls (shut doors). */
  constructor(public bvh: MeshBVH, private readonly spawn: Vector3, private readonly blocks: () => Iterable<Block> = () => []) {
    bvh.getBoundingBox(this.bounds);
    this.reset();
    this.respawns = 0;
  }

  reset(): void {
    this.feet.copy(this.spawn);
    this.velocity.set(0, 0, 0);
    const y = this.floorBelow(BODY.step + 0.6, 6);
    if (y !== null) this.feet.y = y;
    this.viewY = this.feet.y;
    this.rest = 0;
    this.respawns++;
  }

  /** Puts the person somewhere else, on the floor below that point. */
  place(x: number, y: number, z: number): void {
    this.feet.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.feet.y = this.floorBelow(BODY.step + 0.6, 6) ?? y;
    this.viewY = this.feet.y;
  }

  /** The furniture has changed around the person. If something stands here now, they step aside to the nearest free spot; `walls` is what has stayed. */
  settle(walls: MeshBVH): void {
    const { x, y, z } = this.feet, ray = new Ray();
    for (let r = 0; r <= 3; r += 0.1) for (let k = 0, n = Math.max(1, Math.round(r * 40)); k < n; k++) {
      const a = (k / n) * 2 * Math.PI, dx = Math.cos(a), dz = Math.sin(a);
      if (r > 0) {                                    // not through a wall into the next room
        ray.origin.set(x, y + 1, z);
        ray.direction.set(dx, 0, dz);
        if ((walls.raycastFirst(ray, 2)?.distance ?? Infinity) < r + BODY.radius) continue;
      }
      this.feet.set(x + dx * r, y, z + dz * r);
      const floor = this.floorBelow(BODY.step, 2 * BODY.step, walls);      // looked up at each spot: a door sill is higher than the room beside it
      if (floor === null || !this.free(floor)) continue;
      this.velocity.set(0, 0, 0);
      this.viewY = this.feet.y;
      return;
    }
    this.feet.set(x, y, z);                           // nowhere to go: walking pushes them out
  }

  /** Metres from the eye to the nearest thing one can bump into, doors and furniture too; no more than `most`. */
  clearance(eye: Vector3, most: number): number {
    let d = this.bvh.closestPointToPoint(eye, this.nearest, 0, most)?.distance ?? most;
    for (const b of this.blocks()) d = Math.min(d, b.box.distanceToPoint(eye));
    return d;
  }

  /** Room for the whole body here, with the feet on this floor and not on something that stands on it? Leaning against a wall is fine. */
  private free(floor: number): boolean {
    this.feet.y = floor;
    const y = this.floorBelow(BODY.step, BODY.step + 0.1), near = BODY.radius - 0.005;
    if (y === null || Math.abs(y - floor) > 0.03) return false;
    this.capsule();
    const { seg, box } = this, touches = (t: ExtendedTriangle): boolean => t.closestPointToSegment(seg, this.tri, this.cap) < near;
    if (this.bvh.shapecast({ intersectsBounds: (b) => b.intersectsBox(box), intersectsTriangle: touches })) return false;
    for (const b of this.blocks()) if (!this.clear(b, near)) return false;
    return true;
  }

  /** wish: direction on the ground, length 0..1. */
  update(dt: number, wish: { x: number; z: number }): void {
    this.rest = Math.min(this.rest + dt, 0.25);
    while (this.rest >= FIXED) {
      this.rest -= FIXED;
      this.tick(FIXED, wish);
    }
    const k = 1 - Math.exp(-dt * 14);
    this.viewY += (this.feet.y - this.viewY) * (Math.abs(this.feet.y - this.viewY) > 1 ? 1 : k);
  }

  private tick(dt: number, wish: { x: number; z: number }): void {
    const len = Math.hypot(wish.x, wish.z);
    const s = len > 1 ? BODY.speed / len : BODY.speed;
    const ease = 1 - Math.exp(-dt * 12);
    this.velocity.x += (wish.x * s - this.velocity.x) * ease;
    this.velocity.z += (wish.z * s - this.velocity.z) * ease;
    this.feet.x += this.velocity.x * dt;
    this.feet.z += this.velocity.z * dt;
    this.slide();

    const reach = this.grounded ? BODY.step : 0.02;
    const y = this.floorBelow(BODY.step, BODY.step + reach + Math.max(0, -this.velocity.y * dt));
    if (y !== null && this.velocity.y <= 0) {
      this.feet.y = y;
      this.velocity.y = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
      this.velocity.y = Math.max(this.velocity.y - BODY.gravity * dt, -30);
      this.feet.y += this.velocity.y * dt;
    }
    if (this.feet.y < this.bounds.min.y - 3 || !Number.isFinite(this.feet.y)) this.reset();
  }

  /** Height of the highest walkable surface under the body, looking from `up` above the feet down over `length`. */
  private floorBelow(up: number, length: number, bvh = this.bvh): number | null {
    let best: number | null = null;
    const r = BODY.radius * 0.6;
    for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]] as const) {
      this.ray.origin.set(this.feet.x + dx, this.feet.y + up, this.feet.z + dz);
      this.ray.direction.copy(DOWN);
      const hit = bvh.raycastFirst(this.ray, 2);
      if (!hit || hit.distance > length || Math.abs(hit.face?.normal.y ?? 1) < BODY.slope) continue;
      if (best === null || hit.point.y > best) best = hit.point.y;
    }
    return best;
  }

  /** Is there nothing of this block inside the body? */
  clear(b: Block, radius = BODY.radius): boolean {
    this.capsule();
    return !b.box.intersectsBox(this.box) || b.triangles.every((t) => t.closestPointToSegment(this.seg, this.tri, this.cap) >= radius);
  }

  private capsule(): void {
    const { radius, height, step } = BODY;
    this.seg.start.set(this.feet.x, this.feet.y + step + radius, this.feet.z);
    this.seg.end.set(this.feet.x, this.feet.y + height - radius, this.feet.z);
    this.box.makeEmpty().expandByPoint(this.seg.start).expandByPoint(this.seg.end).expandByScalar(radius);
  }

  /** Pushes the capsule out of everything it touches, sideways only. */
  private slide(): void {
    const { radius } = BODY;
    for (let i = 0; i < 3; i++) {
      const { seg, box } = this;
      this.capsule();
      let moved = false;
      const touch = (t: ExtendedTriangle): boolean => {
        const d = t.closestPointToSegment(seg, this.tri, this.cap);
        if (d >= radius) return false;
        this.push.subVectors(this.cap, this.tri);
        if (this.push.lengthSq() < 1e-12) t.getNormal(this.push);
        this.push.y = 0;
        const l = this.push.length();
        if (l < 1e-6) return false;                 // straight above or below: the floor rays deal with it
        this.push.multiplyScalar(Math.min(radius - d, 0.05) / l);
        seg.start.add(this.push);
        seg.end.add(this.push);
        moved = true;
        return false;
      };
      this.bvh.shapecast({ intersectsBounds: (b) => b.intersectsBox(box), intersectsTriangle: touch });
      for (const b of this.blocks()) if (b.box.intersectsBox(box)) b.triangles.forEach(touch);
      if (!moved) return;
      const dx = seg.start.x - this.feet.x, dz = seg.start.z - this.feet.z, l = Math.hypot(dx, dz);
      this.feet.x = seg.start.x;
      this.feet.z = seg.start.z;
      if (l > 1e-6) {                                // keep the speed along the wall, lose the speed into it
        const into = (this.velocity.x * dx + this.velocity.z * dz) / l;
        if (into < 0) {
          this.velocity.x -= (into * dx) / l;
          this.velocity.z -= (into * dz) / l;
        }
      }
    }
  }
}

/** World-space copy of a mesh's triangles, for building the collision tree. */
export function worldPositions(meshes: Mesh[]): Float32Array {
  const v = new Vector3(), m = new Matrix4();
  let n = 0;
  for (const o of meshes) n += o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position!.count;
  const out = new Float32Array(n * 3);
  let k = 0;
  for (const o of meshes) {
    const p = o.geometry.attributes.position!, ix = o.geometry.index;
    m.copy(o.matrixWorld);
    for (let i = 0, c = ix ? ix.count : p.count; i < c; i++) {
      v.fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(m);
      out[k++] = v.x; out[k++] = v.y; out[k++] = v.z;
    }
  }
  return out;
}
