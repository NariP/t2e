import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildTauriFeed } from "./create-tauri-update.mjs";
import { readReleaseNotes } from "./release-notes.mjs";

const hostArch = process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64";
const targets = {
  "darwin-aarch64": { suffix: "aarch64", triple: "aarch64-apple-darwin" },
  "darwin-x86_64": { suffix: "x64", triple: "x86_64-apple-darwin" },
  "darwin-universal": { suffix: "universal", triple: "universal-apple-darwin" },
};
const helpers = [
  ".out/simulator/capture",
  ".out/simulator/touch",
  ".out/simulator/chrome",
  ".out/agent-desktop/agent-desktop",
  ".out/agent-desktop/agent-desktop-macos-helper",
];
const app = ".out/local-builds/desktop/latest.app";
const source = ".out/t2e-source.tar.gz";

function validateTarget(repo, arch) {
  if (
    !repo ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repo) ||
    repo.split("/").some((part) => part === "." || part === "..")
  )
    throw Error("Provide --repo owner/repo or GITHUB_REPOSITORY.");
  if (!Object.hasOwn(targets, arch)) throw Error("Unsupported macOS architecture.");
}

function validateVersion(version, file) {
  const match =
    typeof version === "string" &&
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
      version,
    );
  if (!match || match[1]?.split(".").some((id) => /^0\d+$/u.test(id)))
    throw Error(`${file} requires a valid SemVer version.`);
}

export function parseReleaseArgs(argv, env = {}) {
  const string = { type: "string" };
  const { values } = parseArgs({
    args: argv[0] === "--" ? argv.slice(1) : argv,
    options: {
      repo: string,
      version: string,
      notes: string,
      "notes-file": string,
      arch: string,
      "notary-profile": string,
      "updater-key": string,
      "skip-notary": { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  const repo = values.repo ?? env.GITHUB_REPOSITORY;
  const arch = values.arch ?? hostArch;
  validateTarget(repo, arch);
  if (values.version !== undefined) validateVersion(values.version, "--version");
  return {
    repo,
    arch,
    version: values.version,
    notes: values.notes ?? "",
    notesFile: values["notes-file"],
    notaryProfile: values["notary-profile"] ?? (env.APPLE_NOTARY_PROFILE || "t2e-notary"),
    preferProfile: Boolean(values["notary-profile"] || env.APPLE_NOTARY_PROFILE),
    updaterKeyPath: values["updater-key"] ?? env.TAURI_UPDATER_KEY_PATH,
    skipNotary: values["skip-notary"] ?? false,
    dryRun: values["dry-run"] ?? false,
  };
}

export async function resolveReleaseNotes(options, version, cwd = ".") {
  if (options.notes?.trim()) return options.notes;
  if (options.notesFile !== undefined) {
    const notes = (await readFile(resolve(cwd, options.notesFile), "utf8")).trim();
    if (!notes) throw new Error("Empty release notes file. Provide nonempty --notes-file content.");
    return notes;
  }
  const changelog = join(cwd, "CHANGELOG.md");
  return existsSync(changelog) ? readReleaseNotes(version, changelog) : "";
}

export function verifyManifestVersions({
  rootPackage,
  uiPackage,
  tauriConfig,
  cargoToml,
  expectedVersion,
}) {
  const section = cargoToml.split(/^\s*\[package\]\s*$/mu)[1]?.split(/^\s*\[/mu)[0];
  const cargoVersion = section?.match(/^\s*version\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/mu)?.[1];
  const versions = {
    "package.json": rootPackage.version,
    "desktop-ui/package.json": uiPackage.version,
    "src-tauri/tauri.conf.json": tauriConfig.version,
    "src-tauri/Cargo.toml": cargoVersion,
  };
  if (expectedVersion !== undefined) versions["--version"] = expectedVersion;
  for (const [file, version] of Object.entries(versions)) validateVersion(version, file);
  if (new Set(Object.values(versions)).size !== 1)
    throw Error(
      `Release version mismatch: ${Object.entries(versions)
        .map(([file, v]) => `${file}=${v}`)
        .join(", ")}`,
    );
  return rootPackage.version;
}

export function releaseUrls({ repo, version, arch = hostArch }) {
  validateTarget(repo, arch);
  validateVersion(version, "Release");
  const { suffix } = targets[arch];
  const tag = `v${version}`;
  const archiveName = `t2e_${suffix}.app.tar.gz`;
  const base = `https://github.com/${repo}/releases`;
  return {
    tag,
    archiveName,
    prerelease: version.includes("-"),
    dmgName: `t2e-${version}-${suffix}.dmg`,
    feedUrl: `${base}/latest/download/latest.json`,
    artifactUrl: `${base}/download/${tag}/${archiveName}`,
  };
}

export function buildReleasePlan({
  repo,
  version,
  arch = hostArch,
  skipNotary = false,
  dryRun = false,
}) {
  const urls = releaseUrls({ repo, version, arch });
  const outputDir = join(".out/releases", version);
  const target = arch === hostArch ? "" : targets[arch].triple;
  return {
    repo,
    version,
    arch,
    dryRun,
    skipNotary,
    ...urls,
    outputDir,
    bundleDir: join("src-tauri/target", target, "release/bundle"),
    artifacts: [urls.dmgName, urls.archiveName, "latest.json"].map((name) => join(outputDir, name)),
    helpers: [...helpers],
    steps: [
      "verify-versions",
      "build-resources",
      ...(target ? ["build-helper-slices"] : []),
      "sign-helpers",
      "package",
      "verify-app",
      "audit",
      "stage",
      "sign-dmg",
      ...(skipNotary ? [] : ["notarize", "staple", "assess"]),
      "feed",
    ],
  };
}

async function loadVersions(expectedVersion) {
  const json = async (path) => JSON.parse(await readFile(path, "utf8"));
  return verifyManifestVersions({
    rootPackage: await json("package.json"),
    uiPackage: await json("desktop-ui/package.json"),
    tauriConfig: await json("src-tauri/tauri.conf.json"),
    cargoToml: await readFile("src-tauri/Cargo.toml", "utf8"),
    expectedVersion,
  });
}

async function credentials(options, env) {
  const path = options.updaterKeyPath;
  const fromFile = async (file) => (await readFile(file, "utf8").catch(() => "")).trim();
  const identity = env.APPLE_SIGNING_IDENTITY?.trim();
  const key = env.TAURI_SIGNING_PRIVATE_KEY?.trim() || (path && (await fromFile(path)));
  const pubkey = env.T2E_UPDATE_PUBLIC_KEY?.trim() || (path && (await fromFile(`${path}.pub`)));
  const missing = [];
  if (!identity) missing.push("APPLE_SIGNING_IDENTITY");
  if (!key) missing.push("TAURI_SIGNING_PRIVATE_KEY or --updater-key");
  if (!pubkey) missing.push("T2E_UPDATE_PUBLIC_KEY or the companion .pub file");
  const apple = ["APPLE_ID", "APPLE_TEAM_ID", "APPLE_APP_PASSWORD"];
  let notaryArgs = ["--keychain-profile", options.notaryProfile];
  if (!options.skipNotary && !options.preferProfile && apple.some((name) => env[name])) {
    missing.push(...apple.filter((name) => !env[name]?.trim()));
    notaryArgs = [
      "--apple-id",
      env.APPLE_ID,
      "--team-id",
      env.APPLE_TEAM_ID,
      "--password",
      env.APPLE_APP_PASSWORD,
    ];
  } else if (!options.skipNotary && !options.notaryProfile.trim()) {
    missing.push("APPLE_NOTARY_PROFILE");
  }
  if (missing.length) throw Error(`Missing release settings: ${missing.join(", ")}`);
  if (!identity.startsWith("Developer ID Application: "))
    throw Error("Invalid APPLE_SIGNING_IDENTITY.");
  return {
    identity,
    key,
    pubkey,
    notaryArgs,
    password: env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
  };
}

function commandRunner(env) {
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !/^(?:APPLE_|TAURI_SIGNING_|TAURI_UPDATER_|T2E_UPDATE_|CARGO_TARGET_DIR$|TAURI_CONFIG$)/u.test(
          name,
        ),
    ),
  );
  return (program, args, extra = {}, privateOutput = false) => {
    const result = spawnSync(program, args, {
      env: { ...clean, ...extra },
      encoding: "utf8",
      stdio: privateOutput ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.status !== 0 && args[0] === "notarytool")
      throw Error("Notarization failed. Check the selected keychain profile or Apple credentials.");
    if (result.status !== 0)
      throw Error(`${program} failed (${result.status ?? result.error?.code ?? result.signal}).`);
    return result.stdout;
  };
}

function buildResources(run) {
  if (!existsSync("node_modules/.bin/tauri")) run("pnpm", ["install", "--frozen-lockfile"]);
  run("cargo", [
    "fetch",
    "--locked",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--target",
    targets[hostArch].triple,
  ]);
  run("node", ["scripts/attribution.mjs", "--offline"]);
  run("node", ["scripts/build-agent-desktop.mjs"]);
  for (const integration of [
    "simulator",
    "agent-bridge",
    "browser-engine",
    "chrome-extension",
    "telegram",
  ]) {
    run("node", [`integrations/${integration}/build.mjs`]);
  }
  run("pnpm", ["build"]);
}

async function buildHelperSlices(run, plan, stage, originals) {
  const other = hostArch === "darwin-aarch64" ? "darwin-x86_64" : "darwin-aarch64";
  const triple = targets[other].triple;
  const swiftTarget =
    other === "darwin-aarch64" ? "arm64-apple-macosx14.0" : "x86_64-apple-macosx14.0";
  const cache = "src-tauri/target/agent-desktop";
  const cargo = join(cache, "cargo");
  run("cargo", [
    "build",
    "--locked",
    "--release",
    "--target",
    triple,
    "--target-dir",
    cargo,
    "--manifest-path",
    join(cache, "source/Cargo.toml"),
    "-p",
    "agent-desktop",
    "-p",
    "agent-desktop-macos",
    "--bin",
    "agent-desktop",
    "--bin",
    "agent-desktop-macos-helper",
  ]);
  const swift = { capture: "screencapture-helper", touch: "touch-helper", chrome: "device-chrome" };
  for (const file of plan.helpers) {
    const name = basename(file);
    let slice = join(cargo, triple, "release", name);
    if (swift[name]) {
      slice = join(stage, name);
      run("xcrun", [
        "swiftc",
        "-target",
        swiftTarget,
        "-O",
        `vendor/agent-kit-mobile/packages/mobile-ios/native/${swift[name]}.swift`,
        "-o",
        slice,
      ]);
    }
    const original = join(stage, `${name}.native`);
    await rename(file, original);
    originals.set(file, original);
    if (plan.arch === "darwin-universal")
      run("xcrun", ["lipo", "-create", original, slice, "-output", file]);
    else await copyFile(slice, file);
  }
}

async function bundleFiles(bundleDir) {
  const files = new Map();
  for (const folder of ["dmg", "macos"]) {
    const directory = join(bundleDir, folder);
    if (!existsSync(directory)) continue;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:dmg|app\.tar\.gz(?:\.sig)?)$/u.test(entry.name)) continue;
      const path = join(directory, entry.name);
      const info = await stat(path, { bigint: true });
      files.set(path, `${info.ino}-${info.mtimeNs}`);
    }
  }
  return files;
}

async function packageApp(run, plan, secrets) {
  const before = await bundleFiles(plan.bundleDir);
  const config = JSON.stringify({
    build: { beforeBuildCommand: "true" },
    plugins: { updater: { pubkey: secrets.pubkey } },
  });
  const args = ["package:release", "--config", config, "--ci"];
  if (plan.arch !== hostArch) args.push("--target", targets[plan.arch].triple);
  run(
    "pnpm",
    args,
    {
      APPLE_SIGNING_IDENTITY: secrets.identity,
      TAURI_SIGNING_PRIVATE_KEY: secrets.key,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: secrets.password,
      T2E_UPDATE_PUBLIC_KEY: secrets.pubkey,
      T2E_UPDATE_FEED: plan.feedUrl,
      CARGO_TARGET_DIR: resolve("src-tauri/target"),
    },
    true,
  );
  if (plan.arch !== hostArch) {
    const { publishDesktop } = await import("./local-builds.mjs");
    await publishDesktop(process.cwd(), join(plan.bundleDir, "macos/t2e.app"));
  }
  const after = await bundleFiles(plan.bundleDir);
  const fresh = [...after.keys()].filter((file) => before.get(file) !== after.get(file));
  const one = (suffix) => {
    const files = fresh.filter((file) => file.endsWith(suffix));
    if (files.length !== 1) throw Error(`Expected one newly built ${suffix} artifact.`);
    return files[0];
  };
  const archive = one(".app.tar.gz");
  if (!fresh.includes(`${archive}.sig`)) throw Error("Missing new updater signature.");
  return { archive, dmg: one(".dmg") };
}

async function publish(stage, outputDir) {
  const previous = join(stage, "previous");
  const replace = existsSync(outputDir);
  if (replace) await rename(outputDir, previous);
  try {
    await rename(join(stage, "release"), outputDir);
  } catch (error) {
    if (replace) await rename(previous, outputDir);
    throw error;
  }
}

async function release(plan, options, env) {
  const { notes } = options;
  const secrets = await credentials(options, env);
  const run = commandRunner(env);
  const parent = dirname(plan.outputDir);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, ".staging-"));
  const dmg = join(stage, plan.dmgName);
  const archive = join(stage, plan.archiveName);
  const signature = `${archive}.sig`;
  const destination = join(stage, "release");
  const originals = new Map();
  let built;
  const steps = {
    "build-resources": () => buildResources(run),
    "build-helper-slices": () => buildHelperSlices(run, plan, stage, originals),
    "sign-helpers": () => {
      for (const file of plan.helpers)
        run(
          "codesign",
          ["--force", "--options", "runtime", "--timestamp", "--sign", secrets.identity, file],
          {},
          true,
        );
    },
    package: async () => {
      built = await packageApp(run, plan, secrets);
    },
    "verify-app": () => run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]),
    audit: async () => {
      try {
        run("node", ["scripts/package-source.mjs"]);
        run("node", ["scripts/audit-distribution.mjs", source, app]);
      } finally {
        await rm(source, { force: true });
      }
    },
    stage: async () => {
      await copyFile(built.dmg, dmg);
      await copyFile(built.archive, archive);
      await copyFile(`${built.archive}.sig`, signature);
    },
    "sign-dmg": () =>
      run("codesign", ["--force", "--sign", secrets.identity, "--timestamp", dmg], {}, true),
    notarize: () => {
      const result = run(
        "xcrun",
        ["notarytool", "submit", dmg, ...secrets.notaryArgs, "--wait", "--output-format", "json"],
        {},
        true,
      );
      let status;
      try {
        status = JSON.parse(result).status;
      } catch {
        throw Error("Unexpected notarytool response.");
      }
      if (status !== "Accepted") throw Error("Notarization was not accepted.");
    },
    staple: () => run("xcrun", ["stapler", "staple", dmg]),
    assess: () =>
      run("xcrun", [
        "spctl",
        "--assess",
        "--type",
        "open",
        "--context",
        "context:primary-signature",
        "-vv",
        dmg,
      ]),
    feed: async () => {
      const artifact = { url: plan.artifactUrl, signature };
      const platforms = { [plan.arch]: artifact };
      if (plan.arch === "darwin-universal") {
        platforms["darwin-aarch64"] = artifact;
        platforms["darwin-x86_64"] = artifact;
      }
      await buildTauriFeed({ version: plan.version, notes, platforms, destination });
      await rename(archive, join(destination, plan.archiveName));
      await rename(dmg, join(destination, plan.dmgName));
      await publish(stage, plan.outputDir);
    },
  };
  try {
    for (const step of plan.steps.slice(1)) {
      console.log(`Release: ${step}`);
      await steps[step]();
    }
  } finally {
    for (const [file, original] of originals) await rename(original, file);
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const options = parseReleaseArgs(process.argv.slice(2), process.env);
    const version = await loadVersions(options.version);
    const notes = await resolveReleaseNotes(options, version);
    const plan = buildReleasePlan({ ...options, version });
    if (!plan.dryRun) await release(plan, { ...options, notes }, process.env);
    console.log(JSON.stringify(plan, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
