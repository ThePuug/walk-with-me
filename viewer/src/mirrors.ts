import {
  BufferAttribute, Color, DoubleSide, Frustum, HalfFloatType, LinearFilter, Material, Matrix4, Mesh, PerspectiveCamera, Ray, Scene, ShaderMaterial, Sphere, Texture, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget,
} from "three";
import type { MeshBVH } from "three-mesh-bvh";
import type { Doors } from "./doors";

const REACH = 14;                                     // metres; beyond that the still picture is enough
const LARGEST = 1024;                                 // pixels along the longer side of a reflection
const TOUCH = 0.15;                                   // panes in one plane with a smaller gap than this, such as two door frames, are one mirror
const NEAREST = 0.03;                                 // closer to its plane than this a mirror is only a line

/** A flat rectangle: its corner, its sides (right and up as seen in the reflection) and the way it looks. All in world coordinates. */
export interface Pane { corner: Vector3; right: Vector3; up: Vector3; normal: Vector3 }

const eye = new Vector3(), z = new Vector3(), d = new Vector3(), x1 = new Vector3(), y1 = new Vector3();
/**
 * Puts a camera behind the glass, where the eye would be if it were reflected, and lets it look out through the part
 * s0..s1, t0..t1 of the pane. Its near plane is the glass, so nothing behind the mirror gets in the way, and each pixel
 * of its picture belongs to one spot on the glass: no projection is needed to show it.
 */
export function lookOut(cam: PerspectiveCamera, from: Vector3, p: Pane, s0 = 0, s1 = 1, t0 = 0, t1 = 1): void {
  const far = d.subVectors(from, p.corner).dot(p.normal);
  eye.copy(from).addScaledVector(p.normal, -2 * far);
  const w = p.right.length(), h = p.up.length();
  x1.copy(p.right).divideScalar(w);
  y1.copy(p.up).divideScalar(h);
  z.copy(p.normal).negate();
  cam.matrixWorld.makeBasis(x1, y1, z).setPosition(eye);
  cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  d.subVectors(p.corner, eye);
  const l = d.dot(x1), b = d.dot(y1);
  cam.projectionMatrix.makePerspective(l + s0 * w, l + s1 * w, b + t1 * h, b + t0 * h, far, 900);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
}

interface Mirror {
  mesh: Mesh; still: Material; pane: Pane; ball: Sphere;
  /** The pane in the mesh's own coordinates: a corner and two sides. It may hang on a door. */
  corner: Vector3; right: Vector3; up: Vector3; normal: Vector3;
  size: number; box: [number, number, number, number]; px: Vector2;
}
/** One reflection, and a surface for every pane that shows a part of it. */
interface Slot { target: WebGLRenderTarget; materials: ShaderMaterial[] }
/** Panes side by side in one plane, like the two doors of a closet: they share one reflection, so one is never live while the other stands still. */
interface Group { of: Mirror[]; size: number; box: [number, number, number, number]; px: Vector2 }

/** The rectangle around a flat mesh, upright if possible. */
function measure(mesh: Mesh): Pick<Mirror, "corner" | "right" | "up" | "normal"> {
  const pos = mesh.geometry.getAttribute("position"), nor = mesh.geometry.getAttribute("normal") as BufferAttribute, v = new Vector3();
  const normal = new Vector3().fromBufferAttribute(nor, 0).normalize();
  const up = new Vector3(0, 1, 0).transformDirection(new Matrix4().copy(mesh.matrixWorld).invert());
  up.addScaledVector(normal, -up.dot(normal));
  if (up.lengthSq() < 0.01) up.set(1, 0, 0).addScaledVector(normal, -normal.x);
  up.normalize();
  const right = new Vector3().crossVectors(normal, up), lo = [Infinity, Infinity, 0], hi = [-Infinity, -Infinity, 0];
  let depth = 0;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const a = v.dot(right), b = v.dot(up);
    lo[0] = Math.min(lo[0]!, a); hi[0] = Math.max(hi[0]!, a); lo[1] = Math.min(lo[1]!, b); hi[1] = Math.max(hi[1]!, b);
    depth += v.dot(normal) / pos.count;
  }
  return { normal, corner: new Vector3().addScaledVector(right, lo[0]!).addScaledVector(up, lo[1]!).addScaledVector(normal, depth), right: right.multiplyScalar(hi[0]! - lo[0]!), up: up.multiplyScalar(hi[1]! - lo[1]!) };
}

/**
 * What a line of sight runs into. `walls` is the shape people bump into, so it knows clear panes as well: those are given
 * once more by themselves and do not count. Shut doors are not part of it.
 */
export interface Sight { /** Changes with the layout. */ walls: MeshBVH; panes?: MeshBVH | null; doors?: Pick<Doors, "list"> | null }
const spot = new Vector3();
export function sees(s: Sight, from: Vector3, to: Vector3, ray = new Ray()): boolean {
  const far = to.distanceTo(from) - 0.06;
  ray.direction.subVectors(to, from).normalize();
  ray.origin.copy(from);
  for (const d of s.doors?.list ?? []) if (d.t === 0 && !d.gone) for (const l of d.leaves) if (l.info.way && !l.info.clear) for (const t of l.triangles) {
    if (ray.intersectTriangle(t.a, t.b, t.c, false, spot) && spot.distanceTo(from) < far) return false;
  }
  for (let gone = 0, i = 0; i < 12; i++) {
    const hit = s.walls.raycastFirst(ray, DoubleSide);
    if (!hit || gone + hit.distance > far) return true;
    ray.origin.addScaledVector(ray.direction, hit.distance - 0.03);      // is this the clear pane, or the wall?
    const pane = s.panes?.raycastFirst(ray, DoubleSide);
    if (!pane || pane.distance > 0.06) return false;
    ray.origin.addScaledVector(ray.direction, 0.035);
    gone += hit.distance + 0.005;
  }
  return false;
}

/** Where pane b lies in the squares of pane a: s of a = s0 + s of b * ds. Null if they are not side by side or one above the other in one plane. */
function beside(a: Pane, b: Pane): { s0: number; ds: number; t0: number; dt: number } | null {
  if (a.normal.dot(b.normal) < 0.99999 || Math.abs(d.subVectors(b.corner, a.corner).dot(a.normal)) > 0.002) return null;
  const w = a.right.lengthSq(), h = a.up.lengthSq(), s0 = d.dot(a.right) / w, t0 = d.dot(a.up) / h, ds = b.right.dot(a.right) / w, dt = b.up.dot(a.up) / h;
  if (Math.abs(b.right.dot(a.up)) > 0.001 * h || Math.abs(b.up.dot(a.right)) > 0.001 * w) return null;
  const gs = TOUCH / Math.sqrt(w), gt = TOUCH / Math.sqrt(h);
  return s0 < 1 + gs && s0 + ds > -gs && t0 < 1 + gt && t0 + dt > -gt ? { s0, ds, t0, dt } : null;
}

function surface(map: Texture): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { map: { value: map }, corner: { value: new Vector3() }, right: { value: new Vector3() }, up: { value: new Vector3() }, from: { value: new Vector2() }, scale: { value: new Vector2(1, 1) }, limit: { value: new Vector2(1, 1) }, sky: { value: null as Texture | null }, skyLight: { value: 0 }, eye: { value: new Vector3() }, facing: { value: new Vector3() } },
    vertexShader: `uniform vec3 corner, right, up; varying vec2 st; varying vec3 at;
void main() { vec3 p = position - corner; st = vec2(dot(p, right) / dot(right, right), dot(p, up) / dot(up, up)); vec4 w = modelMatrix * vec4(position, 1.0); at = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    // the sky is a photo that is shown as it is, without exposure. The room is not, so the sky is left out of its picture and added here
    fragmentShader: `uniform sampler2D map, sky; uniform float skyLight; uniform vec3 eye, facing; uniform vec2 from, scale, limit; varying vec2 st; varying vec3 at;
void main() {
  vec4 room = texture2D(map, clamp((st - from) * scale, vec2(0.0), limit));
  vec3 d = reflect(normalize(at - eye), facing);
  vec3 above = texture2D(sky, vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5)).rgb * skyLight;
  gl_FragColor = vec4(room.rgb, 1.0);
  #include <tonemapping_fragment>
  gl_FragColor.rgb = (gl_FragColor.rgb + above * (1.0 - min(1.0, room.a))) * vec3(0.915, 0.935, 0.925);
  #include <colorspace_fragment>
}`,
  });
}

/**
 * Real mirrors, cheaply: only panes that are in view, near and not behind a wall are drawn again, each cut to the part on
 * the screen and no sharper than the screen. All others keep the still picture they got while loading.
 */
export class Mirrors {
  /** How many reflections are drawn at once, and how sharp. Goes down on a slow phone. */
  limit: number;
  detail: number;
  /** How many the last picture needed. */
  shown = 0;
  private readonly list: Mirror[];
  private readonly slots: Slot[] = [];
  private readonly cam = new PerspectiveCamera();
  private readonly view = new Frustum();
  private readonly ray = new Ray();
  private readonly m = new Matrix4();
  private readonly before = new Color();

  constructor(meshes: Mesh[], private readonly sight: Sight, private readonly fine: boolean) {
    this.limit = 3;
    this.detail = fine ? 1 : 0.8;
    this.list = meshes.map((mesh) => {
      const r = measure(mesh);
      return { mesh, still: mesh.material as Material, ...r, pane: { corner: new Vector3(), right: new Vector3(), up: new Vector3(), normal: new Vector3() }, ball: new Sphere(), size: 0, box: [0, 1, 0, 1], px: new Vector2() };
    });
    this.cam.matrixAutoUpdate = this.cam.matrixWorldAutoUpdate = false;
  }

  /** Fewer and softer reflections; false if nothing is left to save. */
  ease(): boolean {
    if (this.shown === 0 || this.limit === 0) return false;
    if (this.limit > 1) { this.limit = 1; this.detail *= 0.75; } else if (this.detail > 0.45) this.detail *= 0.7; else this.limit = 0;
    for (const s of this.slots.splice(this.limit)) free(s);
    return true;
  }

  /** The page is slow without any mirror in view: they were not to blame. */
  restore(): void { this.limit = 3; this.detail = this.fine ? 1 : 0.8; }

  /** Where the pane is now, which part of it is on the screen and how large. 0 = not to be seen. */
  private look(m: Mirror, camera: PerspectiveCamera, height: number): number {
    if (!m.mesh.visible) return 0;                    // belongs to the other layout
    const p = m.pane, w = m.mesh.matrixWorld;
    p.corner.copy(m.corner).applyMatrix4(w);
    p.normal.copy(m.normal).transformDirection(w);
    p.right.addVectors(m.corner, m.right).applyMatrix4(w).sub(p.corner);      // with the scale: small meshes are stored in units of their own
    p.up.addVectors(m.corner, m.up).applyMatrix4(w).sub(p.corner);
    const from = camera.position, front = d.subVectors(from, p.corner).dot(p.normal);
    if (front < NEAREST) return 0;
    m.ball.center.copy(p.corner).addScaledVector(p.right, 0.5).addScaledVector(p.up, 0.5);
    m.ball.radius = Math.hypot(p.right.length(), p.up.length()) / 2;
    const far = m.ball.center.distanceTo(from) - m.ball.radius;
    if (far > REACH || !this.view.intersectsSphere(m.ball)) return 0;
    // cut the rectangle at the edges of the screen
    let poly: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let k = 0; k < 4; k++) {
      const q = this.view.planes[k]!, a = q.distanceToPoint(p.corner), dx = q.normal.dot(p.right), dy = q.normal.dot(p.up), out: typeof poly = [];
      poly.forEach((c, i) => {
        const n = poly[(i + 1) % poly.length]!, c1 = a + c[0] * dx + c[1] * dy, n1 = a + n[0] * dx + n[1] * dy;
        if (c1 >= 0) out.push(c);
        if (c1 >= 0 !== n1 >= 0) { const t = c1 / (c1 - n1); out.push([c[0] + (n[0] - c[0]) * t, c[1] + (n[1] - c[1]) * t]); }
      });
      poly = out;
      if (poly.length < 3) return 0;
    }
    const s = poly.map((c) => c[0]), t = poly.map((c) => c[1]), box = m.box;
    box[0] = Math.min(...s); box[1] = Math.max(...s); box[2] = Math.min(...t); box[3] = Math.max(...t);
    // behind a wall? One free line to it is enough
    const at = (a: number, b: number): Vector3 => eye.copy(p.corner).addScaledVector(p.right, box[0] + (box[1] - box[0]) * a).addScaledVector(p.up, box[2] + (box[3] - box[2]) * b).addScaledVector(p.normal, 0.02);
    if (!([[0.5, 0.5], [0.08, 0.92], [0.92, 0.92], [0.08, 0.3], [0.92, 0.3]] as const).some(([a, b]) => sees(this.sight, from, at(a, b), this.ray))) return 0;
    // pixels: as large as the pane would be if it faced the eye, no sharper than the screen shows it
    const near = Math.max(0.15, front, far), k = (height / (2 * Math.tan((camera.fov * Math.PI) / 360) * near)) * this.detail;
    m.px.set(p.right.length() * (box[1] - box[0]) * k, p.up.length() * (box[3] - box[2]) * k);
    const most = Math.max(m.px.x, m.px.y);
    if (most > LARGEST) m.px.multiplyScalar(LARGEST / most);
    m.px.set(Math.min(LARGEST, Math.ceil(m.px.x / 16) * 16), Math.min(LARGEST, Math.ceil(m.px.y / 16) * 16));
    let area = 0;                                     // how much of the view it fills
    for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; area += (a[0] * b[1] - b[0] * a[1]) / 2; }
    return (area * p.right.length() * p.up.length() * front) / Math.max(0.05, m.ball.center.distanceTo(from)) ** 3;
  }

  private slot(i: number): Slot {
    return (this.slots[i] ??= (() => {
      const target = new WebGLRenderTarget(LARGEST, LARGEST, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false, samples: this.fine ? 4 : 0 });
      target.scissorTest = true;
      return { target, materials: [] };
    })());
  }

  /** The panes to be drawn, those side by side in one plane together. */
  private groups(): Group[] {
    const all: Group[] = [];
    for (const m of this.list.filter((q) => q.size > 1e-4).sort((a, b) => b.size - a.size)) {
      const g = all.find((q) => beside(q.of[0]!.pane, m.pane)), at = g && beside(g.of[0]!.pane, m.pane);
      if (!g || !at) { all.push({ of: [m], size: m.size, box: [...m.box], px: m.px.clone() }); continue; }
      const [s0, s1, t0, t1] = g.box, wide = g.px.x / (s1 - s0), high = g.px.y / (t1 - t0);      // pixels for the whole first pane: the others are as sharp
      g.of.push(m);
      g.size += m.size;
      g.box = [Math.min(s0, at.s0 + m.box[0] * at.ds), Math.max(s1, at.s0 + m.box[1] * at.ds), Math.min(t0, at.t0 + m.box[2] * at.dt), Math.max(t1, at.t0 + m.box[3] * at.dt)];
      g.px.set(wide * (g.box[1] - g.box[0]), high * (g.box[3] - g.box[2]));
      const most = Math.max(g.px.x, g.px.y);
      if (most > LARGEST) g.px.multiplyScalar(LARGEST / most);
      g.px.set(Math.min(LARGEST, Math.ceil(g.px.x / 16) * 16), Math.min(LARGEST, Math.ceil(g.px.y / 16) * 16));
    }
    return all.sort((a, b) => b.size - a.size).slice(0, this.limit);
  }

  /** Before the picture itself: what the mirrors in view show from here. */
  draw(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera): void {
    for (const m of this.list) m.mesh.material = m.still;
    this.shown = 0;
    if (!this.list.length || !this.limit) return;
    camera.updateMatrixWorld();
    this.view.setFromProjectionMatrix(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const m of this.list) m.size = this.look(m, camera, renderer.domElement.height);
    const seen = this.groups();
    if (!seen.length) return;
    const ready: [Mirror, ShaderMaterial][] = [], sky = scene.background as Texture | null, photo = Boolean((sky as Texture | null)?.isTexture), alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.before);
    if (photo) { scene.background = null; renderer.setClearColor(0x000000, 0); }
    for (const [i, g] of seen.entries()) {
      const s = this.slot(i), [s0, s1, t0, t1] = g.box, w = g.px.x, h = g.px.y, first = g.of[0]!.pane;
      lookOut(this.cam, camera.position, first, s0, s1, t0, t1);
      s.target.viewport.set(0, 0, w, h);
      s.target.scissor.set(0, 0, w, h);
      for (const m of g.of) m.mesh.visible = false;   // the others show their still picture in here
      renderer.setRenderTarget(s.target);
      renderer.render(scene, this.cam);
      for (const [k, m] of g.of.entries()) {
        const at = k ? beside(first, m.pane)! : { s0: 0, ds: 1, t0: 0, dt: 1 }, material = (s.materials[k] ??= surface(s.target.texture)), u = material.uniforms;
        m.mesh.visible = true;
        u.corner!.value.copy(m.corner);
        u.right!.value.copy(m.right);
        u.up!.value.copy(m.up);
        u.from!.value.set((s0 - at.s0) / at.ds, (t0 - at.t0) / at.dt);
        u.scale!.value.set((w / LARGEST / (s1 - s0)) * at.ds, (h / LARGEST / (t1 - t0)) * at.dt);
        u.limit!.value.set((w - 0.5) / LARGEST, (h - 0.5) / LARGEST);
        u.sky!.value = photo ? sky : null;
        u.skyLight!.value = photo ? scene.backgroundIntensity : 0;
        u.eye!.value.copy(camera.position);
        u.facing!.value.copy(m.pane.normal);
        ready.push([m, material]);
      }
    }
    renderer.setRenderTarget(null);
    if (photo) { scene.background = sky; renderer.setClearColor(this.before, alpha); }
    for (const [m, material] of ready) m.mesh.material = material;
    this.shown = seen.length;
  }

  /** Lets the graphics card prepare everything while the loading screen is still up, so the first mirror does not stutter. */
  prepare(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera): void {
    if (!this.list.length) return;
    const s = this.slot(0), m = this.list[0]!;
    renderer.setRenderTarget(s.target);
    renderer.compile(scene, camera);
    renderer.setRenderTarget(null);
    m.mesh.material = s.materials[0] ??= surface(s.target.texture);
    renderer.compile(scene, camera);
    m.mesh.material = m.still;
  }

  dispose(): void { for (const m of this.list) m.mesh.material = m.still; for (const s of this.slots) free(s); }
}

function free(s: Slot): void { s.target.dispose(); for (const m of s.materials) m.dispose(); }
