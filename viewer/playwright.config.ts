import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { dir } from "./export/places.mjs";

// Places may bring browser tests of their own, in e2e/ of their folder. The demo is tested by the ones here.
// They are copied, because a test finds Playwright only from inside this folder.
const own = path.join(dir, "e2e"), here = "e2e/_places";
if (existsSync(own) && !process.env.TEST_WORKER_INDEX) { rmSync(here, { recursive: true, force: true }); cpSync(own, here, { recursive: true }); }

// Phone-size check against the finished build. Chromium's touch emulation stands in for a real phone.
export default defineConfig({
  testDir: existsSync(own) ? here : "e2e",
  testIgnore: existsSync(own) ? [] : ["_places/**"],
  timeout: 60_000,
  maxFailures: 2,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:4173", launchOptions: { args: process.platform === "win32" ? ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] } },
  projects: [
    { name: "phone upright", use: { ...devices["Pixel 7"] } },
    { name: "phone sideways", use: { ...devices["Pixel 7 landscape"] } },
  ],
  webServer: { command: "npm run preview", url: "http://localhost:4173", reuseExistingServer: true },
});
