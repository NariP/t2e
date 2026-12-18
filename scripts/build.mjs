import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { publishWeb } from "./local-builds.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
await publishWeb(root, async (stage) => {
  const steps = [
    ...(process.env.T2E_SKIP_BUILD_TYPECHECK === "1" ? [] : [["pnpm", "typecheck"]]),
    ["vite", "build", "--outDir", stage],
    ...[
      "integrations/chrome-extension/build.mjs",
      "integrations/telegram/build.mjs",
      "integrations/simulator/build.mjs",
      "integrations/agent-bridge/build.mjs",
      "integrations/browser-engine/build.mjs",
      "scripts/build-agent-desktop.mjs",
      "scripts/attribution.mjs",
    ].map((script) => [process.execPath, script]),
  ];
  for (const [bin, ...args] of steps) {
    const run = spawnSync(bin, args, { cwd: root, stdio: "inherit" });
    if (run.status !== 0) throw run.error ?? Error(`${bin} failed with status ${run.status}`);
  }
});
