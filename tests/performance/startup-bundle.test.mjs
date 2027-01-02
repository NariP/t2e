import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { buildUi as build } from "../support/ui.mjs";

const ON_DEMAND = [
  "desktop-ui/src/components/remote-app.tsx",
  "desktop-ui/src/components/desktop-pet.tsx",
  "desktop-ui/src/components/remote-session-card.tsx",
  "desktop-ui/src/components/vault-panel.tsx",
  "desktop-ui/src/components/connector-panel.tsx",
  "desktop-ui/src/components/provider-panel.tsx",
  "desktop-ui/src/components/code-view/panel.tsx",
  "desktop-ui/src/components/secret-entry.tsx",
  "desktop-ui/src/components/weather-panel.tsx",
  "desktop-ui/src/components/project-context-panel.tsx",
  "desktop-ui/src/components/review-panel.tsx",
  "desktop-ui/src/components/browser-workspace.tsx",
  "desktop-ui/src/components/figma-connection.tsx",
  "desktop-ui/src/components/google-connect.tsx",
  "desktop-ui/src/components/task-list/panel.tsx",
  "desktop-ui/src/features/organizations/EnvImport.tsx",
  "desktop-ui/src/components/provider-balances.tsx",
  "desktop-ui/src/components/subscription-limits.tsx",
  "desktop-ui/src/components/notification-inbox.tsx",
];
const ON_DEMAND_PACKAGES = ["qrcode.react"];

async function startupGraph() {
  const { metafile } = await build({
    entryPoints: [resolve("desktop-ui/src/main.tsx")],
    alias: { "@": resolve("desktop-ui/src") },
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    splitting: true,
    outdir: "out",
    jsx: "automatic",
    logLevel: "error",
    loader: {
      ".css": "empty",
      ".webp": "dataurl",
      ".png": "dataurl",
      ".svg": "dataurl",
      ".woff2": "empty",
      ".md": "text",
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.MODE": '"test"',
      "import.meta.env.DEV": "false",
    },
  });
  const reached = new Set();
  const stack = ["desktop-ui/src/main.tsx"];
  while (stack.length) {
    const file = stack.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    for (const edge of metafile.inputs[file]?.imports ?? [])
      if (edge.kind === "import-statement" && !edge.external) stack.push(edge.path);
  }
  return { reached, inputs: metafile.inputs };
}

test("the desktop screen loads remote, pet, account and single-panel screens only when they are opened", async () => {
  const { reached, inputs } = await startupGraph();
  assert.ok(reached.has("desktop-ui/src/App.tsx"), "the graph follows static imports");
  assert.equal(reached.has("desktop-ui/src/lib/translation-catalog.generated.json"), false);
  for (const file of ON_DEMAND) {
    assert.ok(inputs[file], `${file} is still part of the app`);
    assert.ok(!reached.has(file), `${file} is loaded at startup`);
  }
  for (const name of ON_DEMAND_PACKAGES)
    assert.deepEqual(
      [...reached].filter((file) => file.includes(`/node_modules/${name}/`)),
      [],
      `${name} is loaded at startup`,
    );
});
