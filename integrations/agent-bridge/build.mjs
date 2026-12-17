import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { writeThirdPartyNotices } from "../third-party.mjs";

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
await writeThirdPartyNotices(
  results.flatMap((r) => Object.keys(r.metafile.inputs)),
  here,
  join(out, "THIRD-PARTY.txt"),
);
