import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const modules = /\b(?:import|export)\s*(?:\(\s*)?(?:[^;"'()]*?\sfrom\s*)?["']([^"']+)["']/gu;

export function verifyBoundary(source) {
  for (const [, name] of source.matchAll(modules))
    if (!/^\.\/[\w-]+\.mjs$/u.test(name))
      throw new Error(`Unexpected dependency in standalone Kit module: ${name}`);
}

export async function verifyKit(directory) {
  const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  const allowed = [
    "LICENSE",
    "NOTICE",
    "packages/browser-core/src/page-functions.json",
    "packages/browser-core/src/protocol.mjs",
    "packages/browser-core/src/tabs.mjs",
    "packages/browser-extension/src/relay.mjs",
    "packages/contracts/src/recipe.mjs",
  ];
  if (JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(allowed))
    throw new Error("Unexpected files in Kit manifest");
  const actual = [];
  async function list(folder, prefix = "") {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) {
        await list(join(folder, entry.name), `${name}/`);
        continue;
      }
      if (!entry.isFile()) throw new Error("Unsupported Kit file");
      actual.push(name);
    }
  }
  await list(directory);
  if (JSON.stringify(actual.sort()) !== JSON.stringify([...allowed, "manifest.json"].sort()))
    throw new Error("Unexpected Kit payload");
  for (const file of allowed) {
    const bytes = await readFile(join(directory, file));
    if (createHash("sha256").update(bytes).digest("hex") !== manifest.files[file])
      throw new Error(`Hash mismatch: ${file}`);
    if (file.endsWith(".mjs")) verifyBoundary(bytes.toString("utf8"));
  }
  return manifest;
}
