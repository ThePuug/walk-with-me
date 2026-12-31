// Last gate before publishing: only the finished page may leave this computer.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dist = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "dist");
const files = readdirSync(dist, { recursive: true }).map(String).map((f) => f.replaceAll("\\", "/")).filter((f) => statSync(path.join(dist, f)).isFile());
const allowed = /^(index\.html|manifest\.webmanifest|icon-(180|192|512)\.png|assets\/[\w.-]+-[\w-]{8}\.(js|css|wasm|glb|webp))$/;
const wrong = files.filter((f) => !allowed.test(f));
// 100 MB is also about the largest file that GitHub takes (100 MiB)
const large = files.filter((f) => f.endsWith(".glb") && statSync(path.join(dist, f)).size > 100e6);
const text = files.filter((f) => /\.(html|js|css)$/.test(f)).map((f) => readFileSync(path.join(dist, f), "utf8")).join("\n");
const cdn = [...text.matchAll(/https?:\/\/(?:unpkg|cdn|fonts|www\.gstatic|ajax|cdnjs|esm)[\w./-]*/g)].map((m) => m[0]);
if (wrong.length || large.length || cdn.length || !files.includes("index.html")) {
  console.error("Not published.", { wrong, "over 100 MB": large, "links to other servers": [...new Set(cdn)] });
  process.exit(1);
}
console.log(`${files.length} files, ${(files.reduce((s, f) => s + statSync(path.join(dist, f)).size, 0) / 1e6).toFixed(1)} MB: nothing but the finished page.`);
