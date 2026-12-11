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
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const out = join(repo, ".out/agent-desktop");
mkdirSync(out, { recursive: true });
if (process.platform !== "darwin") {
  writeFileSync(join(out, "README"), "Mac app control is only built on macOS.\n");
  process.exit(0);
}
const pin = join(repo, "integrations/agent-desktop");
const manifest = JSON.parse(readFileSync(join(pin, "upstream.json"), "utf8"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const cache = join(repo, "src-tauri/target/agent-desktop");
const source = join(cache, "source");
const archive = join(cache, "source.tar.gz");
const patch = resolve(pin, manifest.patch);
mkdirSync(cache, { recursive: true });

let bytes;
try {
  bytes = readFileSync(archive);
} catch {}
if (!bytes || digest(bytes) !== manifest.sha256) {
  const response = await fetch(manifest.url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`agent-desktop source download failed: ${response.status}`);
  bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 64 * 1024 * 1024 || digest(bytes) !== manifest.sha256)
    throw new Error("agent-desktop source checksum mismatch");
  writeFileSync(archive, bytes);
}
const marker = join(cache, "source.marker");
const wanted = `${digest(bytes)}:${digest(readFileSync(patch))}`;
let current = "";
try {
  current = readFileSync(marker, "utf8");
} catch {}
if (current !== wanted || !existsSync(join(source, "Cargo.toml"))) {
  rmSync(source, { recursive: true, force: true });
  mkdirSync(source, { recursive: true });
  execFileSync("/usr/bin/tar", ["-xzf", archive, "--strip-components=1", "-C", source]);
  execFileSync("/usr/bin/git", ["apply", "--check", patch], { cwd: source });
  execFileSync("/usr/bin/git", ["apply", patch], { cwd: source });
  writeFileSync(marker, wanted);
}
const programs = ["agent-desktop", "agent-desktop-macos-helper"];
execFileSync(
  process.execPath,
  [
    join(repo, "scripts/toolchain.mjs"),
    "cargo",
    "build",
    "--locked",
    "--release",
    "--manifest-path",
    join(source, "Cargo.toml"),
    "-p",
    "agent-desktop",
    "-p",
    "agent-desktop-macos",
    ...programs.flatMap((name) => ["--bin", name]),
  ],
  { stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: join(cache, "cargo") } },
);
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
  `agent-desktop ${manifest.version} — Vercel Labs\nhttps://github.com/vercel-labs/agent-desktop\nApache License 2.0. See LICENSE.\nT2E modification: generic bounded AX array read fallback.\nUpstream commit: ${manifest.commit}\nPatch SHA-256: ${digest(readFileSync(patch))}\n`,
);
