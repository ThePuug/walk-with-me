import {
  Box3, BufferAttribute, BufferGeometry, CubeCamera, DirectionalLight, DoubleSide, EquirectangularReflectionMapping, Group, HalfFloatType, HemisphereLight, LinearMipmapLinearFilter, Material, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, MixOperation, Object3D, Scene, ShaderChunk, SkinnedMesh, SRGBColorSpace, Texture, TextureLoader, Vector3, WebGLCubeRenderTarget, WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import transcoderJs from "three/examples/jsm/libs/basis/basis_transcoder.js?url";
import transcoderWasm from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";
import { MeshBVH } from "three-mesh-bvh";
import { type DoorInfo, Doors } from "./doors";
import { halo, type Strip } from "./glow";
import { Mirrors, type Sight } from "./mirrors";
import { worldPositions } from "./player";

export interface World {
  root: Group;
  /** What people bump into, in the layout that is shown. */
  readonly bvh: MeshBVH;
  /** The same without anything that belongs to one layout only. */
  walls: MeshBVH;
  /** Which layout is shown: a room can be there twice, as it is and as it is planned. */
  readonly layout: number;
  setLayout(k: number): void;
  /** For the tests: how many meshes of each layout are drawn, and which light maps the shared rooms wear. */
  readonly shown: { meshes: number[]; maps: number[] };
  doors: Doors;
  mirrors: Mirrors;
  spawn: Vector3;
  yaw: number;
  /** Average light around a point, 1 if the model carries no light. */
  lightAt(p: Vector3): number;
  baked: boolean;
  triangles: number;
  dispose(): void;
}

type Info = { kind?: string; picture?: boolean; vertex?: "light" | "colour" | null; light?: boolean; /** Brightest value of its light map. */ range?: number; /** The same for the second layout, whose light map lies in the slot of the occlusion map. */ range2?: number };

/** The transcoder is part of this build; KTX2Loader only takes a folder, so its two files are looked up by name. */
function ktx2(renderer: WebGLRenderer): KTX2Loader {
  const loader = new KTX2Loader();
  loader.manager.setURLModifier((u) => (u.endsWith("basis_transcoder.js") ? transcoderJs : u.endsWith("basis_transcoder.wasm") ? transcoderWasm : u));
  return loader.setTranscoderPath("").detectSupport(renderer);
}

/** Unlit material: its light comes from the light map or from the vertex colours (stored as square roots). */
function baked(info: Info, src: MeshStandardMaterial, range: number, env: Texture): Material {
  // the loader only logs a picture it cannot decode; a white house is worse than an error page
  if ((info.light && !src.emissiveMap) || (info.picture && !src.map)) throw new Error("A picture of the model could not be read.");
  const shiny = info.kind === "metal" || info.kind === "mirror" || info.kind === "gloss";
  const m = new MeshBasicMaterial({
    name: src.name, map: src.map, color: 0xffffff, vertexColors: Boolean(info.vertex),
    lightMap: info.light ? src.emissiveMap : null, lightMapIntensity: (info.range ?? range) * Math.PI,
    side: DoubleSide, envMap: shiny ? env : null, combine: MixOperation, reflectivity: info.kind === "mirror" ? 0.94 : info.kind === "metal" ? 0.62 : 0.05,
  });
  if (info.kind === "cutout" || info.kind === "plants") { m.alphaTest = 0.5; m.alphaToCoverage = true; }
  if (info.kind === "sheer") { m.transparent = true; m.depthWrite = false; m.forceSinglePass = true; }
  const scale = info.vertex === "light" ? range : 1;
  // The reflection shows the start point in daylight. In a dim room it has to be dimmer too, or taps and handles shine like lamps.
  const metal = info.kind === "metal";
  const lit = info.light ? "dot( lightMapTexel.rgb, vec3( lightMapIntensity * RECIPROCAL_PI / 3.0 ) )" : info.vertex === "light" ? `dot( vColor.rgb * vColor.rgb, vec3( ${(range / 3).toFixed(3)} ) )` : "1.0";
  const mixed = metal
    ? `mix( outgoingLight, envColor.xyz * min( 1.0, sqrt( 1.6 * ${lit} ) ) * outgoingLight / max( 1e-3, max( outgoingLight.r, max( outgoingLight.g, outgoingLight.b ) ) ), specularStrength * reflectivity )`
    : `mix( outgoingLight, envColor.xyz, specularStrength * reflectivity * min( 1.0, ${lit} ) )`;
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace("#include <color_fragment>", info.vertex ? `diffuseColor.rgb *= vColor.rgb * vColor.rgb * ${scale.toFixed(3)};` : "");
    if (shiny && info.kind !== "mirror") s.fragmentShader = s.fragmentShader.replace("#include <envmap_fragment>", ShaderChunk.envmap_fragment.replace("mix( outgoingLight, envColor.xyz, specularStrength * reflectivity )", mixed));
  };
  m.customProgramCacheKey = () => `${info.vertex}${scale}${info.kind}${Boolean(info.light)}`;
  return m;
}

function pane(kind: string, light: number): Material {
  const c = kind === "water" ? [0.10, 0.22, 0.24] : kind === "frosted" ? [0.72, 0.76, 0.77] : [0.55, 0.62, 0.62];
  const m = new MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: kind === "glass" ? 0.1 : kind === "water" ? 0.72 : 0.9, side: DoubleSide, forceSinglePass: true });
  m.color.setRGB(c[0]! * light, c[1]! * light, c[2]! * light);
  return m;
}

export async function loadWorld(url: string, skyUrl: string | null, bytes: number, renderer: WebGLRenderer, scene: Scene, progress: (f: number) => void, reflect?: number[]): Promise<World> {
  const textures = ktx2(renderer);
  const loader = new GLTFLoader().setKTX2Loader(textures).setMeshoptDecoder(MeshoptDecoder);
  const [gltf, sky] = await Promise.all([
    loader.loadAsync(url, (e) => progress(Math.min(1, e.loaded / (bytes || e.total || 1)))),
    skyUrl ? new TextureLoader().loadAsync(skyUrl).catch(() => null) : null,
  ]).finally(() => textures.dispose());
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const extra = root.userData as { viewer?: number; range?: number; sky?: number; light?: number[]; light2?: number[]; doors?: DoorInfo[]; strips?: Strip[] };
  const isBaked = extra.viewer === 1;
  let layout = 0;

  const grids = [extra.light ?? [], ...(extra.light2 ? [extra.light2] : [])].map((l) => {
    const cells = new Map<string, number>();
    for (let i = 0; i + 3 < l.length; i += 4) cells.set(`${l[i]},${l[i + 1]},${l[i + 2]}`, l[i + 3]!);
    return cells;
  });
  const lightAt = (p: Vector3): number => {
    // Blender's x, y, z are three's x, -z, y
    const x = p.x, y = -p.z, z = p.y / 1.3;
    const cells = grids[layout] ?? grids[0]!;
    let s = 0, w = 0;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -1; k <= 1; k++) {
      const c = [Math.floor(x) + i, Math.floor(y) + j, Math.floor(z) + k] as const;
      const v = cells.get(c.join(","));
      if (v === undefined) continue;
      const d = (c[0] + 0.5 - x) ** 2 + (c[1] + 0.5 - y) ** 2 + (c[2] + 0.5 - z) ** 2, q = Math.exp(-d / 1.6);
      s += Math.sqrt(v) * q;
      w += q;
    }
    return w > 1e-4 && s > 0 ? (s / w) ** 2 : 1;
  };

  let spawnNode: Object3D | undefined;
  const colliders: Mesh[] = [], visible: Mesh[] = [];
  root.traverse((o) => {
    if (o.name.toLowerCase() === "spawn") spawnNode = o;
    if (!(o as Mesh).isMesh) return;
    const n = groupName(o);
    if (n.startsWith("collider_")) colliders.push(o as Mesh);
    else visible.push(o as Mesh);
  });
  for (const c of colliders) c.visible = false;
  const solid = colliders.length ? colliders : visible.filter((o) => !groupName(o).startsWith("nocollide_"));
  if (!solid.length) throw new Error("The model has nothing to stand on.");
  const tree = (l: Mesh[]): MeshBVH => new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(worldPositions(l), 3)), { maxDepth: 64 });      // a whole house goes deeper than the usual 40
  const shared = solid.filter((o) => layoutOf(o) === null), layouts = Math.max(0, ...[...colliders, ...visible].map((o) => (layoutOf(o) ?? -1) + 1));
  const trees = layouts ? Array.from({ length: layouts }, (_, k) => tree(solid.filter((o) => (layoutOf(o) ?? k) === k))) : [tree(solid)];
  const walls = layouts ? tree(shared) : trees[0]!;

  const spawn = new Vector3();
  let yaw = 0;
  if (spawnNode) {
    spawnNode.getWorldPosition(spawn);
    // Blender's +Y (forward of the Empty) is -Z here
    const d = new Vector3(0, 0, -1).transformDirection(spawnNode.matrixWorld);
    yaw = Math.atan2(-d.x, -d.z);
  } else {
    walls.getBoundingBox(new Box3()).getCenter(spawn);
  }

  const doors = new Doors(extra.doors ?? []);
  for (const [i, o] of visible.entries()) {
    if (!o.geometry.getAttribute("_leaf")) {
      const leaf = /leaf_(\d+)_end/.exec(o.name);      // a mirror on a door
      if (leaf) doors.carry(o, Number(leaf[1]));
      continue;
    }
    const s = doors.follow(o);
    o.removeFromParent();
    root.add(s);
    visible[i] = s;
  }

  const probe = new WebGLCubeRenderTarget(128, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter });
  const probes: WebGLCubeRenderTarget[] = [probe];
  const twice: { m: MeshBasicMaterial; maps: (Texture | null)[]; light: number[] }[] = [];      // lit differently in each layout
  const appear = (k: number): void => { for (const o of visible) o.visible = (layoutOf(o) ?? k) === k; };
  let triangles = 0;
  if (isBaked) {
    const done = new Map<Material, Material>(), centre = new Vector3();
    for (const o of visible) {
      const src = o.material as MeshStandardMaterial, info = src.userData as Info;
      let m = done.get(src);
      if (!m) {
        if (["glass", "frosted", "water"].includes(info.kind ?? "")) {
          o.geometry.computeBoundingBox();
          m = pane(info.kind!, lightAt((o as SkinnedMesh).isSkinnedMesh ? doors.centre(centre) : o.geometry.boundingBox!.getCenter(centre).applyMatrix4(o.matrixWorld)));
        } else m = baked(info, src, extra.range ?? 1, probe.texture);
        if (info.range2) {
          const { aoMap } = src, b = m as MeshBasicMaterial;
          if (!aoMap || !b.lightMap) throw new Error("A picture of the model could not be read.");
          aoMap.colorSpace = b.lightMap.colorSpace;
          renderer.initTexture(aoMap);                // now, not at the first switch
          twice.push({ m: b, maps: [b.lightMap, aoMap], light: [b.lightMapIntensity, info.range2 * Math.PI] });
        }
        done.set(src, m);
        src.dispose();
      }
      o.material = m;
      o.userData.kind = info.kind;
      if (m.transparent) o.renderOrder = 2;
    }
  } else {
    root.add(new HemisphereLight(0xdfeaff, 0x8a7a66, 1.6));
    const sun = new DirectionalLight(0xfff1dc, 2.2);
    sun.position.set(6, 12, 4);
    root.add(sun);
  }
  for (const k of new Set((extra.strips ?? []).map((s) => s[10]))) {      // light strips shine
    const h = halo(extra.strips!.filter((s) => s[10] === k));
    h.name = k < 0 ? "halo" : `layout${k} halo`;
    root.add(h);
    visible.push(h);
  }
  for (const o of visible) {
    o.matrixAutoUpdate = false;
    triangles += (o.geometry.index?.count ?? o.geometry.attributes.position!.count) / 3;
  }
  scene.add(root);
  appear(0);
  if (sky) {
    sky.mapping = EquirectangularReflectionMapping;
    sky.colorSpace = SRGBColorSpace;
    scene.background = sky;
    scene.backgroundIntensity = extra.sky ?? 1;
  }
  if (isBaked) {                                      // one reflection of one room for everything that shines
    const cam = new CubeCamera(0.1, 200, probe);
    if (reflect) cam.position.set(reflect[0]!, reflect[2]! + 1.5, -reflect[1]!);
    else cam.position.set(spawn.x, spawn.y + 1.5, spawn.z);
    const shiny = visible.filter((o) => (o.material as MeshBasicMaterial).envMap);
    for (const o of shiny) o.visible = false;        // a reflection cannot show what is drawn with it
    cam.update(renderer, scene);
    // a mirror starts with the view from its own middle, taken a little in front of the glass. mirrors.ts replaces it while somebody looks
    for (const o of shiny.filter((x) => x.name.startsWith("mirror"))) {
      const t = new WebGLCubeRenderTarget(128, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter });
      const g = o.geometry, n = new Vector3().fromBufferAttribute(g.attributes.normal as BufferAttribute, 0).transformDirection(o.matrixWorld), at = new Vector3();
      g.computeBoundingBox();
      g.boundingBox!.getCenter(at).applyMatrix4(o.matrixWorld).addScaledVector(n, 0.08);
      const c = new CubeCamera(0.03, 200, t);
      c.position.copy(at);
      appear(layoutOf(o) ?? 0);
      for (const s of shiny) s.visible = false;
      c.update(renderer, scene);
      const m = (o.material as MeshBasicMaterial).clone();
      m.envMap = t.texture;
      o.material = m;
      probes.push(t);
    }
    appear(0);
  }
  // clear panes that stand still; those on doors belong to the doors
  const clear = isBaked ? visible.filter((o) => (o.userData.kind as string | undefined) === "glass" && !(o as SkinnedMesh).isSkinnedMesh) : [];
  const panes = clear.length ? new MeshBVH(new BufferGeometry().setAttribute("position", new BufferAttribute(worldPositions(clear), 3))) : null;
  const sight: Sight = { walls: trees[0]!, panes, doors };
  const mirrors = new Mirrors(isBaked ? visible.filter((o) => o.name.startsWith("mirror")) : [], sight, !matchMedia("(pointer: coarse)").matches);
  return {
    get bvh() { return trees[layout] ?? trees[0]!; },
    get layout() { return layout; },
    get shown() { return { meshes: trees.map((_, k) => visible.filter((o) => o.visible && layoutOf(o) === k).length), maps: twice.map((t) => t.m.lightMap!.id) }; },
    setLayout(k) {
      if (k === layout || !trees[k]) return;
      layout = k;
      appear(k);
      for (const t of twice) { t.m.lightMap = t.maps[k]!; t.m.lightMapIntensity = t.light[k]!; }
      doors.show(k);
      sight.walls = trees[k];
    },
    root, walls, doors, mirrors, spawn, yaw, lightAt, baked: isBaked, triangles,
    dispose() {
      scene.remove(root);
      doors.dispose();
      mirrors.dispose();
      for (const t of probes) t.dispose();
      for (const t of twice) for (const m of t.maps) m?.dispose();
      if (scene.background === sky) scene.background = null;
      sky?.dispose();
      root.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const m = mesh.material as MeshBasicMaterial;
        m.map?.dispose();
        m.lightMap?.dispose();
        m.dispose();
      });
    },
  };
}

/** Name of the object as it was called in Blender; the loader adds numbers when an object has several materials. */
function groupName(o: Object3D): string {
  const p = o.parent && (o.parent as Group).isGroup && o.parent.name && o.name.startsWith(o.parent.name) ? o.parent.name : o.name;
  return p.toLowerCase();
}

/** Which layout a mesh belongs to; null if it is there in all of them. */
function layoutOf(o: Object3D): number | null {
  const m = /layout(\d)/.exec(o.name);
  return m ? Number(m[1]) : null;
}
