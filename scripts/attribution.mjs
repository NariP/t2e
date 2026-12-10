import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const project = fileURLToPath(new URL("../", import.meta.url));
const digest = (data) => createHash("sha256").update(data).digest("hex");
async function readNotices(root, explicit) {
  const files = await readdir(root, { withFileTypes: true });
  const paths = [];
  if (explicit) paths.push(resolve(root, explicit));
  for (const item of files) {
    const path = join(root, item.name);
    if (
      item.isFile() &&
      /^(?:licen[cs]e|notice|copying|copyright|unlicense|authors)(?:$|[.\-_ ])/iu.test(item.name)
    )
      paths.push(path);
    else if (item.isDirectory() && /^(?:licenses?|licences?)$/iu.test(item.name)) {
      for (const file of await readdir(path, { withFileTypes: true }))
        if (file.isFile()) paths.push(join(path, file.name));
    }
  }
  const result = [];
  for (const path of [...new Set(paths)].sort()) {
    const text = await readFile(path, "utf8");
    if (!text.trim()) continue;
    result.push({
      name: relative(root, path).startsWith("..") ? basename(path) : relative(root, path),
      hash: digest(text),
      text,
    });
  }
  return result;
}
async function locate(parent, name, required) {
  let dir = parent;
  while (true) {
    const target = join(dir, "node_modules", name, "package.json");
    try {
      await access(target);
      return dirname(await realpath(target));
    } catch {}
    if (dir === dirname(dir)) break;
    dir = dirname(dir);
  }
  if (required) throw Error(`Missing installed dependency ${name}.`);
}
async function jsPackages() {
  const queue = [];
  for (const parent of [project, join(project, "desktop-ui")]) {
    const product = JSON.parse(await readFile(join(parent, "package.json"), "utf8"));
    for (const name of Object.keys(product.dependencies))
      queue.push({ name, parent, required: true });
  }
  const seen = new Set();
  const components = [];
  for (let i = 0; i < queue.length; i++) {
    const { name, parent, required } = queue[i];
    const root = await locate(parent, name, required);
    if (!root || seen.has(root)) continue;
    seen.add(root);
    const m = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    components.push({
      ecosystem: "npm",
      name: m.name,
      version: m.version,
      license: typeof m.license === "string" ? m.license : (m.license?.type ?? ""),
      notices: await readNotices(root),
    });
    for (const dep of Object.keys({
      ...m.dependencies,
      ...m.optionalDependencies,
      ...m.peerDependencies,
    })) {
      queue.push({
        name: dep,
        parent: root,
        required:
          Object.hasOwn(m.dependencies ?? {}, dep) &&
          !Object.hasOwn(m.optionalDependencies ?? {}, dep),
      });
    }
  }
  return components;
}
async function rustPackages(offline) {
  const env = {
    ...process.env,
    PATH: [process.env.PATH, join(homedir(), ".cargo", "bin")].join(delimiter),
  };
  const target =
    process.env.CARGO_BUILD_TARGET ||
    execFileSync("rustc", ["-vV"], { env, encoding: "utf8" }).match(/^host: (.+)$/mu)?.[1];
  if (!target) throw Error("Cannot determine the native target.");
  const raw = execFileSync(
    "cargo",
    [
      "metadata",
      "--locked",
      ...(offline ? ["--offline"] : []),
      "--manifest-path",
      join(project, "src-tauri/Cargo.toml"),
      "--format-version",
      "1",
      "--filter-platform",
      target,
    ],
    { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  const components = [];
  for (const p of JSON.parse(raw).packages) {
    if (!p.source) continue;
    components.push({
      ecosystem: "cargo",
      name: p.name,
      version: p.version,
      license: p.license ?? "",
      notices: await readNotices(dirname(p.manifest_path), p.license_file),
    });
  }
  return components;
}
export async function generateAttribution(out, offline = true) {
  const all = (await Promise.all([jsPackages(), rustPackages(offline)])).flat();
  const unique = new Map(all.map((c) => [JSON.stringify([c.ecosystem, c.name, c.version]), c]));
  const components = [...unique.values()].sort((a, b) =>
    `${a.ecosystem}/${a.name}@${a.version}`.localeCompare(
      `${b.ecosystem}/${b.name}@${b.version}`,
      "en",
    ),
  );
  const texts = new Map();
  for (const c of components)
    for (const n of c.notices) {
      texts.set(n.hash, n.text);
      n.text = undefined;
    }
  const locks = Object.fromEntries(
    await Promise.all(
      ["pnpm-lock.yaml", "src-tauri/Cargo.lock"].map(async (path) => [
        path,
        digest(await readFile(join(project, path))),
      ]),
    ),
  );
  const index = `${JSON.stringify({ locks, components }, null, 2)}\n`;
  const parts = components.map((c) =>
    [
      `${c.ecosystem} ${c.name} ${c.version}`,
      c.license,
      ...c.notices.map((n) => `${n.name} SHA-256 ${n.hash}`),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  for (const [hash, text] of [...texts].sort(([a], [b]) => a.localeCompare(b, "en")))
    parts.push(`${hash}\n${text}`);
  const notices = `${parts.join("\n\n")}\n`;
  await mkdir(out, { recursive: true });
  await Promise.all([
    writeFile(join(out, "index.json"), index),
    writeFile(join(out, "THIRD-PARTY.txt"), notices),
  ]);
  return { components: components.length, index: digest(index), notices: digest(notices) };
}
if (import.meta.main) {
  const result = await generateAttribution(
    join(project, ".out/attribution"),
    process.argv.includes("--offline"),
  );
  process.stdout.write(`${result.components} dependency notices indexed.\n`);
}
