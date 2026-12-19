import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { launchServer } from "../tests/browser/app-server.mjs";

const root = await mkdtemp(join(tmpdir(), "t2e-exploration-"));
const dest = resolve(".out/exploration");
await mkdir(dest, { recursive: true });
let server;
try {
  const prebuilt = process.env.T2E_PREBUILT_WEB_DIST;
  const siteDir =
    prebuilt && existsSync(join(resolve(prebuilt), "index.html")) ? resolve(prebuilt) : root;
  if (siteDir === root) {
    await build({ build: { outDir: root, emptyOutDir: true }, logLevel: "error" });
  }
  const site = await launchServer(siteDir, { injectHost: true });
  server = site.server;
  const reproduce = process.argv[2];
  const flags = reproduce
    ? ["--reproduce", resolve(reproduce)]
    : ["--time-limit", process.env.T2E_EXPLORATION_TIME ?? "30s", "--exit-on-violation"];
  const trace = join(dest, `trace-${Date.now()}.bin`);
  console.log(`Browser trace: ${trace}`);
  const args = [
    "browser",
    "test",
    "--headless",
    ...(process.env.T2E_CHROME_VARIANT ? ["--chrome-variant", process.env.T2E_CHROME_VARIANT] : []),
    "--output-path",
    trace,
    ...flags,
    site.origin,
    "quality/browser/specification.ts",
  ];
  const child = spawn(resolve("node_modules/.bin/bombadil"), args, { stdio: "inherit" });
  process.exitCode = await new Promise((ok, fail) => {
    child.once("error", fail);
    child.once("close", (code) => ok(code ?? 1));
  });
  if (site.unmocked.length)
    console.log(`Host commands answered with an error: ${site.unmocked.join(", ")}`);
  if (site.violations.length)
    throw Error(`Blocked by the security policy: ${site.violations.join(", ")}`);
} finally {
  if (server) await new Promise((done) => server.close(done));
  await rm(root, { recursive: true, force: true });
}
