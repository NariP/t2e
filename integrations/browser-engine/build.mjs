import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const VERIFIED = "1.58.0";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const library = join(root, "node_modules/playwright-core");
const output = join(root, ".out");
await mkdir(output, { recursive: true });
const stage = await mkdtemp(join(output, ".browser-engine-"));
try {
  const { version } = JSON.parse(await readFile(join(library, "package.json"), "utf8"));
  if (version !== VERIFIED)
    throw Error(
      `playwright-core ${version} is installed; the engine is verified with ${VERIFIED}.`,
    );
  await build({
    entryPoints: [join(here, "src/worker.mjs")],
    outfile: join(stage, "engine.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["playwright-core"],
    legalComments: "external",
    logLevel: "warning",
  });
  await cp(library, join(stage, "node_modules/playwright-core"), {
    recursive: true,
    dereference: true,
    filter: (path) =>
      !/^\/(?:bin|types|node_modules|cli\.js)(?:\/|$)/u.test(path.slice(library.length)),
  });
  await writeFile(
    join(stage, "THIRD-PARTY.txt"),
    `playwright-core@${version}\n${await readFile(join(library, "LICENSE"), "utf8")}`,
  );
  const target = join(output, "browser-engine");
  await rm(target, { recursive: true, force: true });
  await rename(stage, target);
} finally {
  await rm(stage, { recursive: true, force: true });
}
