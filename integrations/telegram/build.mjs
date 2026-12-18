import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { writeThirdPartyNotices } from "../third-party.mjs";
await mkdir(".out/telegram", { recursive: true });
const compilation = await build({
  entryPoints: ["integrations/telegram/bridge.mjs"],
  platform: "node",
  target: "node20",
  format: "cjs",
  bundle: true,
  minify: true,
  legalComments: "external",
  metafile: true,
  plugins: [
    {
      name: "portable-websocket",
      setup(build) {
        build.onResolve({ filter: /^(bufferutil|utf-8-validate)$/ }, (args) => ({
          path: createRequire(join(args.resolveDir, "resolve.cjs")).resolve(
            `${args.path}/fallback.js`,
          ),
        }));
      },
    },
  ],
  outfile: ".out/telegram/bridge.cjs",
});
await writeThirdPartyNotices(
  Object.keys(compilation.metafile.inputs),
  ".",
  ".out/telegram/THIRD-PARTY.txt",
);
