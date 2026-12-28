import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { dir, placesPlugin } from "./export/places.mjs";

// The local preview sends the same headers as Firebase, so the browser tests notice a header that breaks the page.
const hosting = JSON.parse(readFileSync(new URL("./firebase.json", import.meta.url), "utf8")) as { hosting: { headers: { source: string; headers: { key: string; value: string }[] }[] } };
const headers = Object.fromEntries(hosting.hosting.headers[0]!.headers.map((h) => [h.key, h.value]));

export default defineConfig({
  plugins: [placesPlugin()],
  server: { fs: { allow: ["..", dir] } },
  base: "./",
  assetsInclude: ["**/*.glb"],
  build: { target: "es2022", assetsInlineLimit: 0, chunkSizeWarningLimit: 1200, sourcemap: false },
  preview: { headers },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
