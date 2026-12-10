import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "../../.out/agent-bridge");
await mkdir(out, { recursive: true });
const banner = {
  js: "import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);",
};
const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "external",
  metafile: true,
  absWorkingDir: here,
  logLevel: "warning",
};
const results = await Promise.all([
  build({
    ...shared,
    entryPoints: ["agent.ts"],
    outfile: join(out, "agent-bridge.mjs"),
    minify: true,
    keepNames: true,
    banner,
    external: [
      "@anthropic-ai/claude-agent-sdk-darwin-arm64",
      "@anthropic-ai/claude-agent-sdk-darwin-x64",
    ],
  }),
  build({
    ...shared,
    entryPoints: ["gemini-mcp-proxy.ts"],
    outfile: join(out, "gemini-mcp-proxy.mjs"),
    minify: true,
    banner,
  }),
  build({ ...shared, entryPoints: ["dev-servers.ts"], outfile: join(out, "dev-servers.mjs") }),
]);
const notices = new Map();
for (const path of results.flatMap((r) => Object.keys(r.metafile.inputs))) {
  if (!path.includes("node_modules/")) continue;
  let dir = dirname(join(here, path));
  while (basename(dir) !== "node_modules" && dir !== dirname(dir)) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
      if (!pkg.name) throw Error();
      const ref = `${pkg.name}@${pkg.version}`;
      if (!notices.has(ref)) {
        let terms = pkg.license ?? "";
        for (const f of ["LICENSE", "LICENSE.md", "LICENSE.txt", "License", "LICENCE"]) {
          try {
            terms = await readFile(join(dir, f), "utf8");
            break;
          } catch {}
        }
        notices.set(ref, terms);
      }
      break;
    } catch {
      dir = dirname(dir);
    }
  }
}
await writeFile(
  join(out, "THIRD-PARTY.txt"),
  [...notices]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([n, t]) => `${n}\n${t}`)
    .join("\n\n"),
);
