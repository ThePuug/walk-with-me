// Looks for faces that will flicker (z-fighting) in a finished model: node export/check-flicker.mjs [place ... | file.glb] [--all] [--json out.json]
//
// It reads the file the visitor gets, after all rounding. Two faces flicker where they overlap, lie closer together than the depth buffer can
// tell apart, and can be seen. How close is too close depends on how far away one can stand: depth gets coarser with the square of the distance.
// So it first walks through the model from the start, on every floor and through every door, and then looks at each overlap from those places:
// from near and far, as long as nothing is in the way and the overlap is larger than a few pixels.
// Doors are tested shut and open. Without --all, faces of the same material that also have the same light are left out: nobody sees those change places.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Quaternion, Ray, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";

export const NEAR = 0.1;                                    // the least, close to a wall
/** As in src/depth.ts: with room around the eye the picture begins further away, and depth is finer. */
export const nearFor = (clearance) => Math.min(0.4, Math.max(NEAR, (clearance - 0.2) * 0.4));
const BITS = 2 ** 24, SAFE = 2.5;                           // depth steps; how many of them two faces must lie apart
const FARTHEST = 90, PIXELS = 900, EYE = 1.65, SMALLEST = 1e-4;         // metres; pixels per unit of angle on a large screen; m2 of overlap that count
/** How far apart two faces must be to look right from `d` metres. */
export const apart = (d, near = NEAR) => (SAFE * d * d) / (near * BITS) + 5e-5;

/** The light map is laid on flat: carried on to the point of the plane nearest to the origin, it has the same coordinates for all triangles of a surface. */
function origin(a, b, c) {
  const u = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), v = new Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]), n = new Vector3().crossVectors(u, v), l = n.lengthSq();
  if (l < 1e-16) return [0, 0];
  const A = new Vector3(a[0], a[1], a[2]), p = n.clone().multiplyScalar(A.dot(n) / l).sub(A), s = new Vector3().crossVectors(p, v).dot(n) / l, t = new Vector3().crossVectors(u, p).dot(n) / l;
  return [a[3] + s * (b[3] - a[3]) + t * (c[3] - a[3]), a[4] + s * (b[4] - a[4]) + t * (c[4] - a[4])];
}

/** Every triangle that is drawn: corners in metres as in Blender (x, y, z up), material, mesh, door leaf. */
export async function triangles(file) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const root = (await io.readBinary(new Uint8Array(readFileSync(file)))).getRoot();
  const extras = root.getDefaultScene()?.getExtras() ?? {}, P = [], M = [], L = [], N = [], names = [], C = [], U = [], W = [], q = [];
  const mats = root.listMaterials(), v = new Vector3(), m = new Matrix4(), e = [];
  let spawn = [0, 0, 0];
  for (const n of root.listNodes()) {
    if (n.getName() === "spawn") { const [x, y, z] = n.getWorldTranslation(); spawn = [x, -z, y]; }
    const mesh = n.getMesh();
    if (!mesh || /^(collider_|(layout\d )?plants|spawn)/.test(n.getName())) continue;
    const id = names.push(n.getName()) - 1;
    m.fromArray(n.getWorldMatrix());
    for (const p of mesh.listPrimitives()) {
      const a = p.getAttribute("POSITION"), ix = p.getIndices(), leaf = p.getAttribute("_LEAF"), col = p.getAttribute("COLOR_0"), uv = p.getAttribute("TEXCOORD_1"), mi = mats.indexOf(p.getMaterial());
      const pos = new Float64Array(a.getCount() * 3);
      for (let i = 0; i < a.getCount(); i++) { v.fromArray(a.getElement(i, e)).applyMatrix4(m); pos[3 * i] = v.x; pos[3 * i + 1] = -v.z; pos[3 * i + 2] = v.y; }
      for (let i = 0; i < ix.getCount(); i += 3) {
        const t = [ix.getScalar(i), ix.getScalar(i + 1), ix.getScalar(i + 2)];
        for (const k of t) P.push(pos[3 * k], pos[3 * k + 1], pos[3 * k + 2]);
        M.push(mi);
        N.push(id);
        L.push(leaf ? leaf.getScalar(t[0]) : -1);
        if (uv) {                                             // where the light map would be at the origin of the plane: the same for all triangles of one surface
          const [a, b, c] = t.map((k) => [pos[3 * k], pos[3 * k + 1], pos[3 * k + 2], ...uv.getElement(k, q).slice(0, 2)]); U.push(...origin(a, b, c)); W.push(a[3], a[4], b[3], b[4], c[3], c[4]);
        } else { U.push(0, 0); W.push(0, 0, 0, 0, 0, 0); }
        if (col) { let s = 0; for (const k of t) { col.getElement(k, e); s += (e[0] + e[1] + e[2]) / 9; } C.push(s); } else C.push(-1);
      }
    }
  }
  return { P: Float64Array.from(P), M, L, N, C, U, W: Float32Array.from(W), names, mats: mats.map((x) => x.getName()), clear: mats.map((x) => x.getAlphaMode() === "BLEND" || /glass|water/i.test(x.getName())), doors: extras.doors ?? [], layouts: extras.light2 ? 2 : 1, spawn };
}

/** Corners with every door leaf where it is at `t` (0 shut, 1 open). A leaf is stored around its hinge; keys hold its place and turn, y up, at even steps of the way. */
function posed(T, t) {
  const at = new Map();
  for (const d of T.doors) for (const l of d.leaves) {
    const k = l.keys, n = k.length - 1, i = Math.min(n, Math.round(t * n)), m = new Matrix4();
    if (Array.isArray(k[i]) && k[i].length >= 7) m.compose(new Vector3(k[i][0], k[i][1], k[i][2]), new Quaternion(k[i][3], k[i][4], k[i][5], k[i][6]), new Vector3(1, 1, 1));
    else continue;
    at.set(l.i, m);
  }
  const P = Float64Array.from(T.P), v = new Vector3();
  for (let i = 0; i < T.M.length; i++) {
    const m = T.L[i] >= 0 && at.get(T.L[i]);
    if (!m) continue;
    for (let c = 0; c < 3; c++) { const o = 9 * i + 3 * c; v.set(P[o], P[o + 2], -P[o + 1]).applyMatrix4(m); P[o] = v.x; P[o + 1] = -v.z; P[o + 2] = v.y; }
  }
  return P;
}

/** Area and middle of what two triangles share, seen along the normal. Both as [u, v] * 3. */
function shared(a, b) {
  const s = (b[2] - b[0]) * (b[5] - b[1]) - (b[3] - b[1]) * (b[4] - b[0]);
  let P = [[a[0], a[1]], [a[2], a[3]], [a[4], a[5]]];
  const B = s > 0 ? [[b[0], b[1]], [b[2], b[3]], [b[4], b[5]]] : [[b[0], b[1]], [b[4], b[5]], [b[2], b[3]]];
  for (let i = 0; i < 3; i++) {
    const [x0, y0] = B[i], [x1, y1] = B[(i + 1) % 3], f = (p) => (x1 - x0) * (p[1] - y0) - (y1 - y0) * (p[0] - x0), o = [];
    for (let j = 0; j < P.length; j++) {
      const p = P[j], q = P[(j + 1) % P.length], fp = f(p), fq = f(q);
      if (fp >= 0) o.push(p);
      if (fp * fq < 0) { const t = fp / (fp - fq); o.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
    P = o;
    if (P.length < 3) return null;
  }
  let A = 0, cx = 0, cy = 0;
  for (let j = 1; j < P.length - 1; j++) {
    const w = (P[j][0] - P[0][0]) * (P[j + 1][1] - P[0][1]) - (P[j][1] - P[0][1]) * (P[j + 1][0] - P[0][0]);
    A += w; cx += w * (P[0][0] + P[j][0] + P[j + 1][0]) / 3; cy += w * (P[0][1] + P[j][1] + P[j + 1][1]) / 3;
  }
  const us = P.map((p) => p[0]), vs = P.map((p) => p[1]);
  return Math.abs(A) < 1e-12 ? null : { P, area: Math.abs(A) / 2, u: cx / A, v: cy / A, thin: Math.min(Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)) };
}

/** Where the light map of a triangle is read at a point of it. t: its corners as [u, v] * 3, w: their places in the map. */
function lit(t, w, [x, y]) {
  const n = (t[2] - t[0]) * (t[5] - t[1]) - (t[3] - t[1]) * (t[4] - t[0]), b = ((x - t[0]) * (t[5] - t[1]) - (y - t[1]) * (t[4] - t[0])) / n, c = ((t[2] - t[0]) * (y - t[1]) - (t[3] - t[1]) * (x - t[0])) / n;
  return [w[0] + b * (w[2] - w[0]) + c * (w[4] - w[0]), w[1] + b * (w[3] - w[1]) + c * (w[5] - w[1])];
}

/** Eyes of a visitor: every place within reach of the start, 70 cm apart, doors out of the way. */
export function places(T, P, bvh, step = 0.7) {
  const ray = new Ray(), at = new Map(), queue = [], out = [], key = (i, j, z) => `${i},${j},${Math.round(z / 0.8)}`;
  const down = (x, y, z) => { ray.origin.set(x, y, z); ray.direction.set(0, 0, -1); return bvh.raycastFirst(ray, DoubleSide); };
  const go = (i, j, x, y, z) => { const k = key(i, j, z); if (at.has(k)) return; at.set(k, 1); queue.push([i, j, x, y, z]); if ((i + j) % 2 === 0) out.push([x, y, z + EYE]); };
  const h0 = down(T.spawn[0], T.spawn[1], T.spawn[2] + 1);
  go(0, 0, T.spawn[0], T.spawn[1], h0 ? T.spawn[2] + 1 - h0.distance : T.spawn[2]);
  while (queue.length && out.length < 30000) {
    const [i, j, x, y, z] = queue.pop();
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const X = x + a * step, Y = y + b * step, h = down(X, Y, z + 1.1);
      if (!h || h.distance > 1.75 || h.distance < 0.55) continue;
      const Z = z + 1.1 - h.distance;
      ray.origin.set(x, y, z + 1.0); ray.direction.set(X - x, Y - y, Z - z).normalize();
      const w = bvh.raycastFirst(ray, DoubleSide);
      if (!w || w.distance > Math.hypot(step, Z - z)) go(i + a, j + b, X, Y, Z);
    }
  }
  return out;
}

/** Overlaps that flicker, largest first. open: doors open, and only pairs with a door leaf in them. */
export function flicker(T, { layout = 0, open = false, all = false } = {}) {
  const P = posed(T, open ? 1 : 0), n = T.M.length, other = new RegExp(`layout${layout ? 0 : 1}`), use = [], nor = new Float64Array(n * 3), off = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (other.test(T.names[T.N[i]])) continue;
    const o = 9 * i, ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2], vx = P[o + 6] - P[o], vy = P[o + 7] - P[o + 1], vz = P[o + 8] - P[o + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z);
    if (l < SMALLEST) continue;
    nor[3 * i] = x / l; nor[3 * i + 1] = y / l; nor[3 * i + 2] = z / l;
    off[i] = (x * P[o] + y * P[o + 1] + z * P[o + 2]) / l;
    use.push(i);
  }
  // triangles of one plane, both ways of looking, land in the same box: direction in steps of 1/24, place along it in steps of 4 cm
  const box = new Map(), STEP = 0.04, near = (x) => { const r = Math.round(x), f = x - r; return f > 0.38 ? [r, r + 1] : f < -0.38 ? [r, r - 1] : [r]; };
  for (const i of use) {
    let x = nor[3 * i], y = nor[3 * i + 1], z = nor[3 * i + 2], d = off[i];
    const big = Math.abs(z) > 0.02 ? z : Math.abs(y) > 0.02 ? y : x;
    if (big < 0) { x = -x; y = -y; z = -z; d = -d; }
    for (const a of near(x * 24)) for (const b of near(y * 24)) for (const c of near(z * 24)) for (const e of near(d / STEP)) {
      const k = `${a},${b},${c},${e}`, l = box.get(k);
      if (l) l.push(i); else box.set(k, [i]);
    }
  }
  // what blocks the way (all that stands still), and what blocks the view (doors as they are now, glass not)
  const tree = (keep) => {
    const l = [];
    for (let i = 0; i < n; i++) if (!other.test(T.names[T.N[i]]) && keep(i)) l.push(i);
    const xyz = new Float32Array(l.length * 9);
    l.forEach((i, j) => { for (let c = 0; c < 9; c++) xyz[9 * j + c] = P[9 * i + c]; });
    return new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(xyz, 3)), { maxDepth: 64 });
  };
  const still = T.eyes ? null : tree((i) => T.L[i] < 0), spot = new Vector3();
  const eyes = T.eyes ??= places(T, P, still).map((e) => [...e, nearFor(still.closestPointToPoint(spot.set(...e), {}, 0, 1.3)?.distance ?? 1.3)]), view = tree((i) => !T.clear[T.M[i]]), ray = new Ray();
  const SHELLS = [90, 60, 42, 30, 21, 15, 10, 7, 4.5, 3, 1.8, 1, 0.4];
  const a3 = new Vector3(), b3 = new Vector3(), n3 = new Vector3(), WAYS = [[0.05, 0], [0.9, 0.3], [0.9, 2.4], [0.9, 4.5], [1.35, 1.2], [1.35, 3.4], [1.35, 5.5]].map(([t, f]) => [Math.sin(t) * Math.cos(f), Math.sin(t) * Math.sin(f), Math.cos(t)]);
  /** Most overlaps are contacts inside solid parts: all rays that leave them end at the back of a face, or at once. */
  const buried = (w, nn, sg) => {
    n3.set(nn[0] * sg, nn[1] * sg, nn[2] * sg); a3.set(Math.abs(n3.x) > 0.8 ? 0 : 1, Math.abs(n3.x) > 0.8 ? 1 : 0, 0).cross(n3).normalize(); b3.crossVectors(n3, a3);
    let shut = 0;
    for (const [x, y, z] of WAYS) {
      ray.direction.set(0, 0, 0).addScaledVector(a3, x).addScaledVector(b3, y).addScaledVector(n3, z).normalize();
      ray.origin.set(w[0] + n3.x * 0.002, w[1] + n3.y * 0.002, w[2] + n3.z * 0.002);
      const h = view.raycastFirst(ray, DoubleSide);
      if (h && (h.distance < 0.02 || h.face.normal.dot(ray.direction) > 0)) shut++;
    }
    return shut >= 5;                                         // not all seven: a sash sits in its frame, a tap in its wall
  };
  /** The farthest place from which the overlap flickers, or null. A gap seen at a flat angle is a longer way into the depth, so it counts for more. */
  const looked = (p, q, nn, gap, area) => {
    for (const [w, sg] of [[p, 1], [q, -1]]) {
      if (buried(w, nn, sg)) continue;
      const near = [];
      for (const e of eyes) {
        const x = e[0] - w[0], y = e[1] - w[1], z = e[2] - w[2], d = Math.hypot(x, y, z), f = ((x * nn[0] + y * nn[1] + z * nn[2]) * sg) / d;
        if (d > FARTHEST || d < 0.25 || f < 0.012 || gap / f >= apart(d, e[3]) || (area * f * PIXELS * PIXELS) / (d * d) < 6) continue;
        near.push([d, f, e]);
      }
      if (!near.length) continue;
      near.sort((a, b) => b[0] - a[0]);
      let k = 0;
      for (let h = 0; h < SHELLS.length - 1; h++) {
        const shell = [];
        while (k < near.length && near[k][0] > SHELLS[h + 1]) shell.push(near[k++]);
        const many = Math.min(shell.length, 14);
        for (let t = 0; t < many; t++) {
          const [d, f, e] = shell[Math.floor(((t + 0.5) * shell.length) / many)];
          ray.origin.set(...e);
          ray.direction.set(w[0] - e[0], w[1] - e[1], w[2] - e[2]).normalize();
          const hit = view.raycastFirst(ray, DoubleSide);
          if (!hit || hit.distance > d - Math.min(0.015, (gap + apart(d, e[3]) * f) / f + 2e-4)) return { d, needs: apart(d, e[3]) * f, e: e.slice(0, 3) };      // what lies closer in front hides both
        }
      }
    }
    return null;
  };
  const seen = new Set(), found = new Map(), CELL = 0.6;
  /** Looks at one pair: planes, gap, shared area, and from how far it can be seen. */
  const pair = (r, q, ax, U, V) => {
    if (q.u1 < r.u0 + 1e-4 || r.u1 < q.u0 + 1e-4 || q.v1 < r.v0 + 1e-4 || r.v1 < q.v0 + 1e-4) return;
    const [A, B] = r.i < q.i ? [r, q] : [q, r], i = A.i, j = B.i;
    if (open && T.L[i] < 0 && T.L[j] < 0) return;            // nothing has moved here
    if (T.L[i] >= 0 && T.L[i] === T.L[j] && open) return;
    if (T.clear[T.M[i]] && T.clear[T.M[j]]) return;
    // of one material nobody sees them change places, unless they have light of their own: another tone at the corners, or another place in a light map
    const same = T.M[i] === T.M[j] && Math.abs(T.C[i] - T.C[j]) < 0.03 && (T.C[i] >= 0 || Math.abs(T.U[2 * i] - T.U[2 * j]) + Math.abs(T.U[2 * i + 1] - T.U[2 * j + 1]) < 1e-3);
    if (same && !all) return;
    const dot = nor[3 * i] * nor[3 * j] + nor[3 * i + 1] * nor[3 * j + 1] + nor[3 * i + 2] * nor[3 * j + 2];
    if (Math.abs(dot) < 0.9995) return;
    const c = Math.abs(nor[3 * i + ax]), um = (Math.max(A.u0, B.u0) + Math.min(A.u1, B.u1)) / 2, vm = (Math.max(A.v0, B.v0) + Math.min(A.v1, B.v1)) / 2;
    const z = (k, u, v) => (off[k] - nor[3 * k + U] * u - nor[3 * k + V] * v) / nor[3 * k + ax];
    if (Math.abs(z(i, um, vm) - z(j, um, vm)) * c > apart(FARTHEST) * 1.5) return;
    const s = shared(A.t, B.t);
    if (!s) return;
    const area = s.area / c;
    if (area < SMALLEST || s.thin < 0.0015) return;
    // the origin of the plane may be far away, and rounding grows on the way there. What counts is the light on what the two share: ground that lies
    // in both of two pieces, so that no crack shows between them, looks the same whichever is in front
    if (!all && T.W && T.M[i] === T.M[j] && T.C[i] < 0 && T.C[j] < 0) {
      const wi = T.W.subarray(6 * i, 6 * i + 6), wj = T.W.subarray(6 * j, 6 * j + 6);
      if (wi.some(Boolean) && wj.some(Boolean) && s.P.every((c) => { const f = lit(A.t, wi, c), g = lit(B.t, wj, c); return Math.abs(f[0] - g[0]) + Math.abs(f[1] - g[1]) < 1e-3; })) return;
    }
    const za = z(i, s.u, s.v), zb = z(j, s.u, s.v);
    if (dot < 0 && (zb - za) * Math.sign(nor[3 * i + ax]) > 5e-5) return;      // they look at each other across a gap that nobody can see into. In one plane it may be a sheet without thickness: seen or not decides
    const gap = Math.abs(za - zb) * c, large = Math.min(FARTHEST, (Math.sqrt(area) * PIXELS) / 2);
    if (gap >= apart(large)) return;
    const key = i * 4194304 + j;
    if (seen.has(key)) return;
    seen.add(key);
    const p = [0, 0, 0], sg = Math.sign(nor[3 * i + ax]) || 1, nn = [nor[3 * i] * sg, nor[3 * i + 1] * sg, nor[3 * i + 2] * sg];
    p[U] = s.u; p[V] = s.v; p[ax] = Math.max(za, zb);
    const p2 = [...p]; p2[ax] = Math.min(za, zb);
    const eye = looked(p, p2, nn, gap, area);
    if (!eye) return;
    const names = [T.mats[T.M[i]], T.mats[T.M[j]]].sort(), k = `${names.join(" | ")} @${Math.round(p[0] / 1.5)},${Math.round(p[1] / 1.5)},${Math.round(p[2] / 1.2)}`, f = found.get(k);
    const here = { at: p.map((x) => +x.toFixed(3)), gap, from: eye.d, eye: eye.e.map((x) => +x.toFixed(2)), needs: eye.needs, best: area, leaves: [T.L[i], T.L[j]] };
    if (!f) found.set(k, { materials: names, meshes: [T.names[T.N[i]], T.names[T.N[j]]], normal: nn.map((x) => +x.toFixed(2)), area, ...here });
    else { f.area += area; if (area > f.best) Object.assign(f, here); }
  };
  for (const l of box.values()) {
    if (l.length < 2) continue;
    const i0 = l[0], ax = [0, 1, 2].reduce((p, q) => (Math.abs(nor[3 * i0 + q]) > Math.abs(nor[3 * i0 + p]) ? q : p), 0), [U, V] = [[1, 2], [0, 2], [0, 1]][ax];
    const R = l.map((i) => { const o = 9 * i, a = P[o + U], b = P[o + 3 + U], c = P[o + 6 + U], x = P[o + V], y = P[o + 3 + V], z = P[o + 6 + V]; return { i, t: [a, x, b, y, c, z], u0: Math.min(a, b, c), u1: Math.max(a, b, c), v0: Math.min(x, y, z), v1: Math.max(x, y, z) }; });
    if (R.length < 40) { for (let a = 1; a < R.length; a++) for (let b = 0; b < a; b++) pair(R[a], R[b], ax, U, V); continue; }
    // large boxes: only what shares a cell of 60 cm meets; what covers many cells meets everything
    const cells = new Map(), wide = [];
    for (const r of R) {
      const a0 = Math.floor(r.u0 / CELL), a1 = Math.floor(r.u1 / CELL), b0 = Math.floor(r.v0 / CELL), b1 = Math.floor(r.v1 / CELL);
      if ((a1 - a0 + 1) * (b1 - b0 + 1) > 60) { for (const q of wide) pair(r, q, ax, U, V); wide.push(r); continue; }
      for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) { const k = a * 100003 + b, c = cells.get(k); if (c) { for (const q of c) pair(r, q, ax, U, V); c.push(r); } else cells.set(k, [r]); }
    }
    if (wide.length) { const done = new Set(wide.map((r) => r.i)); for (const r of R) if (!done.has(r.i)) for (const q of wide) pair(r, q, ax, U, V); }
  }
  return [...found.values()].sort((a, b) => b.area - a.area);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2), j = args.indexOf("--json"), json = j >= 0 ? args.splice(j, 2)[1] : null, all = args.includes("--all"), asked = args.filter((a) => !a.startsWith("--"));
  const { glb, models } = await import("./places.mjs");
  const wrong = asked.filter((a) => !a.endsWith(".glb") && !(a in models));
  if (wrong.length) { console.error(`There is no place called ${wrong.join(", ")}.`); process.exit(2); }
  let bad = 0;
  const report = {};
  for (const a of asked.length ? asked : Object.keys(models)) {
    const file = a.endsWith(".glb") ? a : glb(a);
    if (!existsSync(file)) { console.log(`${a}: no finished model`); continue; }
    const T = await triangles(file), t0 = Date.now(), leaf = new Map(T.doors.flatMap((d) => d.leaves.map((l) => [l.i, d.name]))), out = [];
    for (let layout = 0; layout < T.layouts; layout++) for (const open of [false, true]) {
      for (const f of flicker(T, { layout, open, all })) out.push({ layout, open, ...f, doors: f.leaves.map((i) => leaf.get(i)).filter(Boolean) });
      console.error(`  layout ${layout}, doors ${open ? "open" : "shut"}: ${out.length} so far, seen from ${T.eyes.length} places, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    const once = [...new Map(out.map((f) => [`${f.materials} ${f.at}`, f])).values()].sort((p, q) => q.area - p.area);
    report[path.basename(file)] = once;
    bad += once.length;
    console.log(`${a}: ${T.M.length} triangles, ${once.length ? `${once.length} places flicker, ${once.reduce((s, f) => s + f.area, 0).toFixed(2)} m2` : "nothing flickers"}`);
    const most = process.env.EVERY_SPOT ? once.length : 60;
    for (const f of once.slice(0, most)) console.log(`  ${(f.area * 1e4).toFixed(0).padStart(7)} cm2  ${(f.gap * 1000).toFixed(2)} mm apart, needs ${(f.needs * 1000).toFixed(2)} (seen from ${f.from.toFixed(1)} m)  at ${f.at.join(", ")}  ${f.materials.join(" | ")}${f.doors.length ? `  [${f.doors.join(", ")}${f.open ? ", open" : ""}]` : ""}`);
    if (once.length > most) console.log(`  ... and ${once.length - most} more`);
  }
  if (json) writeFileSync(json, JSON.stringify(report, null, 1));
  if (bad) process.exitCode = 1;
}
