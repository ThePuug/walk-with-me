// Long reports go into a file, the screen gets the few lines that matter. Whoever reads along pays for every line, above all a language model.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const viewer = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const logs = path.join(viewer, "raw", "log"), cut = (l) => (l.length > 220 ? `${l.slice(0, 217)}...` : l);
/** Runs something, puts all it says into raw/log/NAME.txt and gives back { ok, text, file, seconds }. */
export function quiet(name, cmd, args, options = {}) {
  const t = Date.now(), r = spawnSync(cmd, args, { cwd: viewer, encoding: "utf8", maxBuffer: 1 << 28, ...options });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ?? ""}`.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  return { ok: r.status === 0, text, file: keep(name, text), seconds: Math.round((Date.now() - t) / 1000) };
}
export function keep(name, text) {
  mkdirSync(logs, { recursive: true });
  writeFileSync(path.join(logs, `${name}.txt`), text);
  return `raw/log/${name}.txt`;
}
/** The lines of a failed run that say why: those that name an error, else the last ones. */
export function why(text, most = 12) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()), named = lines.filter((l) => /error|fail|✗|✘|×|expected|received|traceback|older version|is missing|not here/i.test(l));
  return (named.length ? named.slice(0, most) : lines.slice(-most)).map((l) => `   ${cut(l.trim())}`).join("\n");
}
