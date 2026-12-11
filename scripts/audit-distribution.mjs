import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateAttribution } from "./attribution.mjs";
const nativeHeaders = new Set([
  "feedface",
  "cefaedfe",
  "feedfacf",
  "cffaedfe",
  "cafebabe",
  "bebafeca",
  "cafebabf",
  "bfbafeca",
]);
function buildPathType(content) {
  const explicit = [
    [
      "checkout",
      fileURLToPath(new URL("../", import.meta.url)),
      process.cwd(),
      process.env.GITHUB_WORKSPACE,
    ],
    ["cache", process.env.CARGO_HOME, process.env.CARGO_TARGET_DIR, process.env.RUSTUP_HOME],
    ["home", homedir()],
  ];
  for (const [kind, ...candidates] of explicit) {
    for (const path of candidates) {
      if (!path || !isAbsolute(path)) continue;
      const prefix = resolve(path);
      if (prefix !== "/" && (content.includes(`${prefix}/`) || content.includes(`${prefix}\0`)))
        return kind;
    }
  }
  const raw = content.toString("latin1");
  if (/\/Users\/(?!Shared\/)[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\/[A-Za-z0-9_.-]/u.test(raw))
    return "home";
  if (
    /\/(?:private\/)?var\/folders\/[A-Za-z0-9_-]{2,3}\/[A-Za-z0-9_-]{8,}\/(?:T|C)\/[A-Za-z0-9_.-]/u.test(
      raw,
    ) ||
    /\/(?:private\/)?tmp\/t2e-(?:frozen-work|frozen-seed|clean|build)[.-][A-Za-z0-9_-]+\//u.test(
      raw,
    )
  )
    return "temporary";
  return null;
}
export async function auditNativePaths(app) {
  const entries = await readdir(join(app, "Contents"), { recursive: true, withFileTypes: true });
  let inspected = 0;
  let inspectedMain = false;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const handle = await open(path);
    try {
      const magic = Buffer.alloc(4);
      const { bytesRead } = await handle.read(magic, 0, 4, 0);
      if (bytesRead !== 4 || !nativeHeaders.has(magic.toString("hex"))) continue;
      inspected++;
      const name = relative(app, path);
      if (name === join("Contents", "MacOS", "t2e")) inspectedMain = true;
      const kind = buildPathType(await handle.readFile());
      if (kind) throw Error(`Private build path (${kind}) in ${name}`);
    } finally {
      await handle.close();
    }
  }
  if (!inspectedMain) throw Error("Missing packaged Mach-O executable in Contents/MacOS/t2e");
  return inspected;
}
export async function auditDistribution(source, app) {
  const resources = join(app, "Contents", "Resources");
  const archive = join(resources, "chrome", "t2e-chrome-extension.zip");
  const files = ["LICENSE", "NOTICE", "TRADEMARK.md"];
  const fingerprints = { inspectedNativeBinaries: await auditNativePaths(app) };
  for (const name of files) {
    const reference = await readFile(new URL(`../${name}`, import.meta.url));
    const appBytes = await readFile(join(resources, name));
    const sourceBytes = execFileSync("tar", ["-xOf", source, name]);
    if (!appBytes.equals(reference) || !sourceBytes.equals(reference))
      throw new Error(`Missing or changed ${name} in desktop/source distribution`);
    if (name !== "TRADEMARK.md") {
      const chromeBytes = execFileSync("unzip", ["-p", archive, name]);
      if (!chromeBytes.equals(reference))
        throw new Error(`Missing or changed ${name} in embedded extension`);
    }
    fingerprints[name] = createHash("sha256").update(reference).digest("hex");
  }
  for (const kit of ["agent-kit", "agent-kit-task-queue", "agent-kit-ui", "agent-kit-mobile"]) {
    const folder = `vendor/${kit}`;
    const pinned = await readFile(new URL(`../${folder}/manifest.json`, import.meta.url));
    const published = execFileSync("tar", ["-xOf", source, `${folder}/manifest.json`]);
    const mobile = kit === "agent-kit-mobile";
    const packaged = await readFile(
      mobile
        ? join(resources, "simulator", "manifest.json")
        : join(resources, "kit", `${kit}.json`),
    );
    if (!pinned.equals(published) || !pinned.equals(packaged))
      throw Error(`Changed ${kit} manifest in candidate`);
    if (
      kit === "agent-kit" &&
      !pinned.equals(execFileSync("unzip", ["-p", archive, "agent-kit/manifest.json"]))
    )
      throw Error("Changed embedded extension Kit manifest");
    const manifest = JSON.parse(pinned);
    for (const [path, hash] of Object.entries(manifest.files)) {
      const data = execFileSync("tar", ["-xOf", source, `${folder}/${path}`]);
      if (createHash("sha256").update(data).digest("hex") !== hash)
        throw Error(`Changed ${kit}/${path} in source archive`);
      if (
        kit === "agent-kit" &&
        !data.equals(execFileSync("unzip", ["-p", archive, `agent-kit/${path}`]))
      )
        throw Error(`Changed embedded extension Kit ${path}`);
      if (
        mobile &&
        path.startsWith("packages/mobile-ios/third-party/") &&
        !data.equals(await readFile(join(resources, "simulator", `ios-${path.split("/").at(-1)}`)))
      )
        throw Error(`Changed simulator third-party ${path}`);
      if (
        ["LICENSE", "NOTICE"].includes(path) &&
        !data.equals(await readFile(join(resources, mobile ? "simulator" : "kit", path)))
      )
        throw Error(`Changed bundled Kit ${path}`);
    }
    fingerprints[kit] = manifest.commit;
  }
  const uiKitFolder = "desktop-ui/vendor/agent-kit";
  const uiPinned = await readFile(new URL(`../${uiKitFolder}/manifest.json`, import.meta.url));
  const uiManifest = JSON.parse(uiPinned);
  const tarEntries = new Set(
    execFileSync("tar", ["-tzf", source], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const uiInSource = tarEntries.has(`${uiKitFolder}/manifest.json`);
  if (
    uiInSource &&
    !uiPinned.equals(execFileSync("tar", ["-xOf", source, `${uiKitFolder}/manifest.json`]))
  )
    throw Error("Changed desktop-ui agent-kit manifest in candidate");
  for (const [path, hash] of Object.entries(uiManifest.files)) {
    const localData = await readFile(new URL(`../${uiKitFolder}/${path}`, import.meta.url));
    if (createHash("sha256").update(localData).digest("hex") !== hash)
      throw Error(`Changed desktop-ui agent-kit/${path} on disk`);
    if (uiInSource) {
      const sourceData = execFileSync("tar", ["-xOf", source, `${uiKitFolder}/${path}`]);
      if (createHash("sha256").update(sourceData).digest("hex") !== hash)
        throw Error(`Changed desktop-ui agent-kit/${path} in source archive`);
    }
  }
  fingerprints["desktop-ui-agent-kit"] = uiManifest.commit;
  const temp = await mkdtemp(join(tmpdir(), "t2e-audit-"));
  try {
    const expected = await generateAttribution(temp);
    const inventory = JSON.parse(await readFile(join(temp, "index.json"), "utf8"));
    for (const [file, lock] of Object.entries(inventory.locks)) {
      if (
        createHash("sha256")
          .update(execFileSync("tar", ["-xOf", source, file]))
          .digest("hex") !== lock
      )
        throw Error(`Changed dependency lock ${file}`);
    }
    for (const file of ["index.json", "THIRD-PARTY.txt"]) {
      if (
        !(await readFile(join(temp, file))).equals(
          await readFile(join(resources, "attribution", file)),
        )
      )
        throw Error(`Changed dependency attribution ${file}`);
    }
    fingerprints.dependencies = expected;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return fingerprints;
}
if (import.meta.main) {
  const [source, app] = process.argv.slice(2);
  if (!source || !app) throw new Error("Pass a source archive and a bundled macOS .app.");
  process.stdout.write(`${JSON.stringify(await auditDistribution(source, app))}\n`);
}
