import { Ray, Vector3 } from "three";
import type { MeshBVH } from "three-mesh-bvh";

/** Something to tap: a place on a switch, or a lamp itself. As in Blender: middle, direction from left to right, half its size along that, in depth and in height. */
export interface Tap { at: number[]; along: number[]; half: number[]; lamp: number; /** Name of the switch; missing if it is the lamp. */ switch?: string }
/** Written by export/lamps.py. A group of lamps has a number; 0 is what always shines. */
export interface LampInfo {
  names: string[]; tint: number[][]; always: number[]; day: number[]; evening: number[];
  /** Goes on and off with another group. */
  follow: Record<string, number>;
  taps: Tap[];
  /** Light of each group in boxes of 1 x 1 x 1.3 m: x, y, z, light, and so on. */
  light: number[][];
  /** Light maps for the lamps: their size, and the brightest value they hold. */
  maps: [size: number, most: number][];
  /** Number of a light map, a group, and how bright a white point of its blocks is. */
  scale: [map: number, lamp: number, most: number][];
  /** Four numbers each: light map, group, place there, place in the atlases. Both places count from the left, then from the top; of the atlases first the red, then the green, then the blue. */
  blocks: number[];
  /** Points along the side of a block, and of an atlas. */
  block: number;
  atlas: number;
}

/** How many groups the shader knows. */
export const MOST = 40;
/** What is left of the daylight in the evening: little, and blue. */
const DUSK = [0.0075, 0.0105, 0.0175] as const;
const REACH = 5;                                      // metres, as for doors
const LUMA = [0.2126, 0.7152, 0.0722] as const;

interface Target { info: Tap; middle: Vector3; side: Vector3; front: Vector3 }

/** Which lamps are on, and whether it is evening. No rendering in here, so it can be tested alone. */
export class Lamps {
  readonly on: boolean[];
  evening = false;
  /** For the shaders: daylight, and the colour of every group, black while it is off. */
  readonly day = { value: new Vector3(1, 1, 1) };
  readonly tint = { value: Array.from({ length: MOST }, () => new Vector3()) };
  readonly targets: Target[];
  private readonly d = new Vector3();

  constructor(readonly info: LampInfo) {
    this.on = info.names.map(() => false);
    // Blender's x, y, z are three's x, z, -y
    this.targets = info.taps.map((t) => ({ info: t, middle: new Vector3(t.at[0], t.at[2], -t.at[1]!), side: new Vector3(t.along[0], 0, -t.along[1]!), front: new Vector3(-t.along[1]!, 0, -t.along[0]!) }));
    this.set(false);
  }

  /** Day or evening, each with the lamps that are on then. */
  set(evening: boolean): void {
    this.evening = evening;
    const start = evening ? this.info.evening : this.info.day;
    for (const i of this.on.keys()) this.on[i] = this.info.always.includes(i) || start.includes(i);
    this.apply();
  }

  toggle(lamp: number): void {
    if (this.info.always.includes(lamp)) return;
    this.on[lamp] = !this.on[lamp];
    this.apply();
  }

  private apply(): void {
    for (const [a, b] of Object.entries(this.info.follow)) this.on[Number(a)] = this.on[b]!;
    for (const [i, t] of this.info.tint.entries()) this.tint.value[i]!.fromArray(t).multiplyScalar(this.on[i] ? 1 : 0);
    this.day.value.fromArray(this.evening ? [...DUSK] : [1, 1, 1]);
  }

  /** How bright daylight is now, 1 by day. */
  get daylight(): number { const d = this.day.value; return d.x * LUMA[0] + d.y * LUMA[1] + d.z * LUMA[2]; }

  /** The light in each box now, from that of the day and of every lamp that is on. */
  light(day: number[]): number[] {
    const all = new Map<string, number[]>(), add = (l: number[], by: number): void => {
      for (let i = 0; i + 3 < l.length; i += 4) {
        const k = `${l[i]},${l[i + 1]},${l[i + 2]}`, c = all.get(k);
        if (c) c[3] = c[3]! + l[i + 3]! * by; else all.set(k, [l[i]!, l[i + 1]!, l[i + 2]!, l[i + 3]! * by]);
      }
    };
    add(day, this.daylight);
    for (const [i, l] of this.info.light.entries()) if (this.on[i]) add(l, 1);
    return [...all.values()].flat();
  }

  /**
   * The switch or lamp that a ray points at, and how far away it is. Switches are small, so close by is good enough; of several the nearest to the ray counts.
   * `nearer` = how far one can see in this direction: a wall or a shut door in front hides it.
   */
  aim(ray: Ray, walls: MeshBVH, nearer = Infinity): { lamp: number; far: number } | null {
    let best: { lamp: number; far: number } | null = null, least = Infinity, free = -1;
    for (const { info, middle, side, front } of this.targets) {
      if (this.info.always.includes(info.lamp)) continue;
      const far = this.d.subVectors(middle, ray.origin).dot(ray.direction);
      if (far < 0.05 || far > REACH) continue;
      this.d.copy(ray.origin).addScaledVector(ray.direction, far).sub(middle);
      const off = [this.d.dot(side), this.d.dot(front), this.d.y].map((v, i) => Math.max(0, Math.abs(v) - info.half[i]!)), beside = Math.hypot(off[0]!, off[1]!, off[2]!);
      const miss = beside + 0.05 * this.d.length() + (info.switch ? 0 : 0.01);
      if (beside > 0.012 + 0.014 * far || miss >= least) continue;
      if (free < 0) free = Math.min(nearer, walls.raycastFirst(ray, 2)?.distance ?? Infinity);
      // a lamp may hang a little inside of what one bumps into
      if (far > free + (info.switch ? 0.12 : 0.3)) continue;
      least = miss;
      best = { lamp: info.lamp, far };
    }
    return best;
  }
}
