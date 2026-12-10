import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { build } from "esbuild";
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
const notices = new Map();
for (const path of Object.keys(compilation.metafile.inputs)) {
  if (!path.includes("node_modules/")) continue;
  let dir = dirname(path);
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
  ".out/telegram/THIRD-PARTY.txt",
  [...notices]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([n, t]) => `${n}\n${t}`)
    .join("\n\n"),
);
