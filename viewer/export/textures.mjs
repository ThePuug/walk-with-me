// Compresses pictures for the graphics card. Several at a time, and a picture that has not changed since an earlier export comes
// from raw/ktx: wood, tiles and cloth stay the same nearly always, and they take most of the time.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

const version = JSON.parse(readFileSync(new URL("../node_modules/ktx2-encoder/package.json", import.meta.url), "utf8")).version;

/** jobs: [{ file, options }] -> Map from file to the KTX2 data. */
export async function compress(jobs, store) {
  mkdirSync(store, { recursive: true });
  const out = new Map(), todo = [];
  let kept = 0;
  for (const { file, options } of jobs) {
    const src = readFileSync(file), name = createHash("sha256").update(version).update(JSON.stringify(options)).update(src).digest("hex").slice(0, 40), at = path.join(store, `${name}.ktx2`);
    if (existsSync(at)) {
      const now = new Date();
      utimesSync(at, now, now);
      out.set(file, new Uint8Array(readFileSync(at)));
      kept++;
    } else todo.push({ file, options, src, at });
  }
  todo.sort((a, b) => b.src.length - a.src.length);      // the large ones first, so no thread is left with one at the end
  const threads = Array.from({ length: Math.min(todo.length, Math.max(1, Math.min(8, availableParallelism() - 2))) }, () => new Worker(new URL("./ktx-worker.mjs", import.meta.url)));
  let next = 0;
  await Promise.all(threads.map((w) => new Promise((ok, no) => {
    const give = () => {
      const id = next++, j = todo[id];
      if (!j) { ok(); return; }
      w.postMessage({ id, src: new Uint8Array(j.src), options: j.options });
    };
    w.on("message", ({ id, data, error }) => {
      const j = todo[id];
      if (error) { no(new Error(`${path.basename(j.file)}: ${error}`)); return; }
      writeFileSync(`${j.at}.part`, data);
      renameSync(`${j.at}.part`, j.at);
      out.set(j.file, data);
      give();
    });
    w.on("error", no);
    give();
  }))).finally(() => Promise.all(threads.map((w) => w.terminate())));
  // what nobody has asked for in 30 days goes
  for (const f of readdirSync(store)) if (Date.now() - statSync(path.join(store, f)).mtimeMs > 30 * 864e5) unlinkSync(path.join(store, f));
  return { out, kept, made: todo.length };
}
