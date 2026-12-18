import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const licenseFiles = ["LICENSE", "LICENSE.md", "LICENSE.txt", "License", "LICENCE"];

async function terms(dir, pkg) {
  for (const f of licenseFiles) {
    try {
      return await readFile(join(dir, f), "utf8");
    } catch {}
  }
  return pkg.license ?? "";
}

export async function writeThirdPartyNotices(inputs, base, file) {
  const notices = new Map();
  for (const path of inputs) {
    if (!path.includes("node_modules/")) continue;
    let dir = dirname(join(base, path));
    while (basename(dir) !== "node_modules" && dir !== dirname(dir)) {
      try {
        const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
        if (!pkg.name) throw Error();
        const ref = `${pkg.name}@${pkg.version}`;
        if (!notices.has(ref)) notices.set(ref, await terms(dir, pkg));
        break;
      } catch {
        dir = dirname(dir);
      }
    }
  }
  await writeFile(
    file,
    [...notices]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([n, t]) => `${n}\n${t}`)
      .join("\n\n"),
  );
}
