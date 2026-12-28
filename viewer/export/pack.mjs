// Packs the raw export of one model into the final .glb: small attributes, compressed geometry and textures.
// node export/pack.mjs RAW_DIR OUT.glb
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { getBounds, NodeIO, PropertyType } from "@gltf-transform/core";
import { ALL_EXTENSIONS, KHRTextureBasisu, KHRTextureTransform } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";
import { compress } from "./textures.mjs";

const [raw, out] = process.argv.slice(2);
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
const doc = await io.read(path.join(raw, "scene.glb"));
const info = JSON.parse(await readFile(path.join(raw, "scene.json"), "utf8"));
const root = doc.getRoot();

// Light maps need smooth gradients (UASTC); colour pictures take a quarter of the space as ETC1S. So does the light outside:
// stone, wood and gravel hide what that loses
const how = (file, light) => light === "coarse"
  ? { isUASTC: false, qualityLevel: 255, compressionLevel: 3, generateMipmap: true, isPerceptual: false, isSetKTX2SRGBTransferFunc: true }
  : light
  ? { isUASTC: true, needSupercompression: true, enableRDO: true, rdoQualityLevel: 0.75, uastcLDRQualityLevel: 1, generateMipmap: true, isPerceptual: false, isSetKTX2SRGBTransferFunc: true }
  : { isUASTC: false, qualityLevel: file === "plants.png" ? 200 : 160, compressionLevel: 2, generateMipmap: true, isSetKTX2SRGBTransferFunc: true };
const jobs = new Map(), want = (file, light) => { if (file && !jobs.has(file)) jobs.set(file, { file: path.join(raw, file), options: how(file, light) }); };
for (const m of root.listMaterials()) {
  const t = info.materials[m.getName()], light = t?.coarse ? "coarse" : true;
  if (!t) continue;
  want(t.map, false);
  want(t.light, light);
  for (const o of t.others ?? []) want(o.light, light);
}
const started = Date.now(), { out: ready, kept, made } = await compress([...jobs.values()], path.join(raw, "..", "ktx"));
console.log(`PACK pictures: ${kept} as before, ${made} compressed in ${((Date.now() - started) / 1000).toFixed(0)} s`);
const cache = new Map();
const sizes = { textures: 0, light: 0 };
function texture(file, light) {
  if (!cache.has(file)) {
    const data = ready.get(path.join(raw, file));
    sizes[light ? "light" : "textures"] += data.byteLength;
    cache.set(file, doc.createTexture(file.replace(".png", "")).setMimeType("image/ktx2").setImage(data));
  }
  return cache.get(file);
}

const WRAP = { repeat: 10497, mirror: 33648, clamp: 33071 };
for (const m of root.listMaterials()) {
  const t = info.materials[m.getName()];
  if (!t) continue;
  m.setBaseColorTexture(null).setEmissiveTexture(null).setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null);
  m.setBaseColorFactor([...(t.colour ?? [1, 1, 1]), 1]).setMetallicFactor(0).setRoughnessFactor(1);
  if (t.map) {
    m.setBaseColorTexture(texture(t.map, false));
    m.getBaseColorTextureInfo().setTexCoord(0).setWrapS(WRAP[t.wrap]).setWrapT(WRAP[t.wrap]);
  }
  if (t.light) {
    m.setEmissiveTexture(texture(t.light, t.coarse ? "coarse" : true));
    m.getEmissiveTextureInfo().setTexCoord(1).setWrapS(WRAP.clamp).setWrapT(WRAP.clamp);
  }
  // the light of the second layout travels in a slot that is not used otherwise
  if (t.others?.length > 1) throw new Error("There is room for two layouts only.");
  if (t.others?.length) {
    m.setOcclusionTexture(texture(t.others[0].light, t.coarse ? "coarse" : true));
    m.getOcclusionTextureInfo().setTexCoord(1).setWrapS(WRAP.clamp).setWrapT(WRAP.clamp);
  }
  m.setExtras({ kind: t.kind, picture: Boolean(t.map), vertex: t.vertex ?? null, light: Boolean(t.light), ...(t.range ? { range: t.range } : {}), ...(t.others?.length ? { range2: t.others[0].range } : {}) });
}
const transform = doc.createExtension(KHRTextureTransform);
// repeating coordinates run over many tiles: they are stored as 0..1, and the material scales them back. One scale for all parts of a material.
const range = new Map();
const spread = (uv) => { const e = [], lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (let i = 0; i < uv.getCount(); i++) { uv.getElement(i, e); for (const k of [0, 1]) { lo[k] = Math.min(lo[k], e[k]); hi[k] = Math.max(hi[k], e[k]); } } return { even: lo.map((v) => Math.floor(v / 2) * 2), hi }; };
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
  const uv = p.getAttribute("TEXCOORD_0"), t = info.materials[p.getMaterial()?.getName()] ?? {};
  if (!uv || !t.map || t.wrap === "clamp") continue;
  const { even, hi } = spread(uv), was = range.get(p.getMaterial()) ?? [1e-4, 1e-4];
  range.set(p.getMaterial(), was.map((w, k) => Math.max(w, hi[k] - even[k])));
}
const SHINY = new Set(["gloss", "metal", "mirror", "glass", "frosted", "water"]);
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
  const t = info.materials[p.getMaterial()?.getName()] ?? {};
  if (!SHINY.has(t.kind)) p.setAttribute("NORMAL", null);
  if (!t.map) p.setAttribute("TEXCOORD_0", null);
  if (!t.light) p.setAttribute("TEXCOORD_1", null);
  if (!t.vertex) p.setAttribute("COLOR_0", null);
  const c = p.getAttribute("COLOR_0");
  if (c) {                                        // 0..1 values as fine as one byte, and finer where they are small: one byte would leave dark things only a few steps
    const n = c.getCount(), a = new Uint16Array(n * 4), e = [];
    const short = (x) => { const v = Math.round(Math.min(1, Math.max(0, x)) * 65535), s = Math.min(8, Math.max(0, 26 - Math.clz32(v))); return Math.min(65535, Math.round(v / 2 ** s) * 2 ** s); };
    for (let i = 0; i < n; i++) { c.getElement(i, e); for (let k = 0; k < 3; k++) a[i * 4 + k] = short(e[k]); a[i * 4 + 3] = 65535; }
    c.setArray(a).setType("VEC4").setNormalized(true);
  }
  const uv = p.getAttribute("TEXCOORD_0"), size = range.get(p.getMaterial());
  if (uv && size) {
    const n = uv.getCount(), { even } = spread(uv), e = [];
    const a = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { uv.getElement(i, e); for (const k of [0, 1]) a[i * 2 + k] = Math.min(1, (e[k] - even[k]) / size[k]); }
    p.setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(a).setBuffer(root.listBuffers()[0]));
    p.getMaterial().getBaseColorTextureInfo().setExtension("KHR_texture_transform", transform.createTransform().setScale(size));
  }
  const leaf = p.getAttribute("_LEAF");             // number of the door leaf a point belongs to
  if (leaf && !/^(layout\d )?doors/.test(mesh.getName())) p.setAttribute("_LEAF", null);
  else if (leaf) leaf.setArray(Uint16Array.from(leaf.getArray(), Math.round));
}
root.getDefaultScene()?.setExtras({ viewer: 1, title: info.title, range: info.range, sky: info.sky, light: info.light[0].flat(), doors: info.doors, ...(info.strips?.length ? { strips: info.strips } : {}), ...(info.light.length > 1 ? { light2: info.light[1].flat() } : {}) });
await doc.transform(dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }), weld(), prune({ keepAttributes: true, keepLeaves: true, keepExtras: true }));
let vertices = 0, triangles = 0;
for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) { vertices += p.getAttribute("POSITION").getCount(); triangles += p.getIndices().getCount() / 3; }
if (cache.size) doc.createExtension(KHRTextureBasisu).setRequired(true);
// Points are rounded to a grid. One grid for the whole model keeps points together that lie together, so no hairlines open between
// two pieces. In a large model with hills around it the steps would become too wide: there every mesh gets a grid of its own.
const { min, max } = getBounds(root.getDefaultScene()), wide = Math.max(...max.map((v, i) => v - min[i]));
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "medium", quantizePosition: 16, quantizationVolume: wide < 60 ? "scene" : "mesh", quantizeTexcoord: 16, quantizeColor: 16, quantizeNormal: 8 }));
console.log(wide < 60 ? `PACK points rounded to ${((wide / 65535) * 1000).toFixed(2)} mm, on one grid for the whole model` : "PACK points rounded on a grid for each mesh, the model is too wide for one");
await io.write(out, doc);
await sharp(path.join(raw, "sky.png")).webp({ quality: 82 }).toFile(out.replace(/\.glb$/, ".sky.webp"));
const mb = (b) => (b / 1e6).toFixed(2) + " MB", size = (await stat(out)).size;
console.log(`PACK ${path.basename(out)}: ${mb(size)} | colour pictures ${mb(sizes.textures)}, light maps ${mb(sizes.light)}, rest ${mb(size - sizes.textures - sizes.light)} | ${triangles} triangles, ${vertices} points, ${root.listMaterials().length} materials`);
await writeFile(out.replace(/\.glb$/, ".report.json"), JSON.stringify({ bytes: size, ...sizes, triangles, vertices, materials: root.listMaterials().length }, null, 1));
