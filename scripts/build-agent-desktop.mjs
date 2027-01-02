import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const out = join(repo, ".out/agent-desktop");
const pin = join(repo, "integrations/agent-desktop");
const cache = join(repo, "src-tauri/target/agent-desktop");
const source = join(cache, "source");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function agentDesktopPlan(argv, sourceDir) {
  const fetchOnly = argv.includes("--fetch-only");
  const manifest = join(sourceDir, "Cargo.toml");
  if (fetchOnly) {
    return { cargo: ["cargo", "fetch", "--locked", "--manifest-path", manifest], programs: [] };
  }
  const programs = ["agent-desktop", "agent-desktop-macos-helper"];
  return {
    cargo: [
      "cargo",
      "build",
      "--locked",
      "--release",
      "--manifest-path",
      manifest,
      "-p",
      "agent-desktop",
      "-p",
      "agent-desktop-macos",
      ...programs.flatMap((name) => ["--bin", name]),
    ],
    programs,
  };
}

async function prepareSource(manifest, patches) {
  const archive = join(cache, "source.tar.gz");
  mkdirSync(cache, { recursive: true });
  let bytes = existsSync(archive) ? readFileSync(archive) : null;
  if (!bytes || digest(bytes) !== manifest.sha256) {
    const response = await fetch(manifest.url, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`agent-desktop source download failed: ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 64 * 1024 * 1024 || digest(bytes) !== manifest.sha256)
      throw new Error("agent-desktop source checksum mismatch");
    writeFileSync(archive, bytes);
  }
  const marker = join(cache, "source.marker");
  const wanted = `v3:${digest(bytes)}:${patches.map(({ sha256 }) => sha256).join(":")}`;
  const current = existsSync(marker) ? readFileSync(marker, "utf8") : "";
  if (current !== wanted || !existsSync(join(source, "Cargo.toml"))) {
    rmSync(source, { recursive: true, force: true });
    mkdirSync(source, { recursive: true });
    execFileSync("/usr/bin/tar", ["-xzf", archive, "--strip-components=1", "-C", source]);
    const patchOptions = {
      cwd: source,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: cache },
    };
    for (const { path } of patches) {
      execFileSync("/usr/bin/git", ["apply", "--check", path], patchOptions);
      execFileSync("/usr/bin/git", ["apply", path], patchOptions);
    }
    writeFileSync(marker, wanted);
  }
}

async function main() {
  const { cargo, programs } = agentDesktopPlan(process.argv.slice(2), source);
  if (programs.length && process.platform !== "darwin") {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "README"), "Mac app control is only built on macOS.\n");
    return;
  }
  const manifest = JSON.parse(readFileSync(join(pin, "upstream.json"), "utf8"));
  const patches = manifest.patches.map((name) => {
    const path = resolve(pin, name);
    return { name, path, sha256: digest(readFileSync(path)) };
  });
  await prepareSource(manifest, patches);
  execFileSync(process.execPath, [join(repo, "scripts/toolchain.mjs"), ...cargo], {
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: join(cache, "cargo") },
  });
  if (!programs.length) return;

  mkdirSync(out, { recursive: true });
  for (const name of programs) {
    const target = join(out, name);
    copyFileSync(join(cache, "cargo/release", name), target);
    chmodSync(target, 0o755);
    if (process.env.APPLE_SIGNING_IDENTITY) {
      execFileSync(
        "/usr/bin/codesign",
        [
          "--force",
          "--timestamp",
          "--options",
          "runtime",
          "--identifier",
          `app.t2e.${name}`,
          "--sign",
          process.env.APPLE_SIGNING_IDENTITY,
          target,
        ],
        { stdio: "inherit" },
      );
    }
  }
  copyFileSync(join(source, "LICENSE"), join(out, "LICENSE"));
  writeFileSync(
    join(out, "THIRD_PARTY_NOTICES"),
    `agent-desktop ${manifest.version} — Vercel Labs\nhttps://github.com/vercel-labs/agent-desktop\nApache License 2.0. See LICENSE.\nT2E modifications: generic bounded AX array read fallback, in-process headless daemon, AXObserver settle and notifications, and visible-row reads for long lists.\nUpstream commit: ${manifest.commit}\n${patches.map(({ name, sha256 }) => `Patch SHA-256 (${name}): ${sha256}\n`).join("")}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
