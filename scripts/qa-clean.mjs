import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const DEFAULT_APP_BINARY = join(
  REPO_ROOT,
  "src-tauri/target/release/bundle/macos/t2e.Dev.app/Contents/MacOS/t2e",
);
export const KEYCHAIN_SERVICE = "app.t2e.vault.wrapping-key";
export const DEV_PROFILE_SUBPATH = "Library/Application Support/app.t2e.desktop.dev";
export const CHROME_FOLDER = "Library/Application Support/Google/Chrome";
const CHROME_NOTICE =
  "Chrome pairing cannot finish in this run: Chrome starts the T2E host with your own home folder, so the host reaches the installed app instead of this profile. Check a full pairing in a separate macOS user account.";

export function parseQaArgs(argv) {
  let keep = false;
  let ssh = true;
  let app = DEFAULT_APP_BINARY;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--keep") {
      keep = true;
    } else if (arg === "--no-ssh") {
      ssh = false;
    } else if (arg === "--app") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Pass a binary path after --app.");
      }
      app = resolve(next);
      i += 1;
    } else if (arg.startsWith("--app=")) {
      const value = arg.slice("--app=".length);
      if (!value) throw new Error("Pass a binary path after --app=.");
      app = resolve(value);
    } else {
      throw new Error(`Unknown qa:clean option: ${arg}`);
    }
  }
  return { keep, ssh, app };
}

export function buildCleanEnv(baseEnv, tempHome) {
  const { T2E_PROFILE_ROOT: _profile, T2E_DEV_INSTANCE: _dev, ...rest } = baseEnv;
  return { ...rest, HOME: tempHome, CFFIXED_USER_HOME: tempHome };
}

export function keychainAccountHash(profilePath) {
  return createHash("sha256").update(profilePath, "utf8").digest("hex");
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export async function prepareTempHome({
  realHome = homedir(),
  baseDir = tmpdir(),
  ssh = true,
} = {}) {
  const tempHome = await mkdtemp(join(baseDir, "t2e-qa-"));
  await mkdir(join(tempHome, "Library/Application Support"), { recursive: true });
  await mkdir(join(tempHome, "Library/Preferences"), { recursive: true });

  const links = [
    "Library/Keychains",
    "Library/Preferences/com.apple.security.plist",
    join(CHROME_FOLDER, "Local State"),
  ];
  if (ssh) links.push(".ssh");

  for (const path of links) {
    const source = join(realHome, path);
    if (await exists(source)) {
      await mkdir(dirname(join(tempHome, path)), { recursive: true });
      await symlink(source, join(tempHome, path));
    }
  }
  return tempHome;
}

export async function cleanupTempHome(
  tempHome,
  {
    keep = false,
    deleteKeychain = (service, account) => {
      spawnSync("/usr/bin/security", ["delete-generic-password", "-s", service, "-a", account], {
        stdio: "ignore",
      });
    },
  } = {},
) {
  if (keep) return { kept: true, keychainHash: null };
  const profileDir = join(tempHome, DEV_PROFILE_SUBPATH);
  let keychainHash = null;
  if (await exists(profileDir)) {
    const canonical = await realpath(profileDir);
    keychainHash = keychainAccountHash(canonical);
    deleteKeychain(KEYCHAIN_SERVICE, keychainHash);
  }
  await rm(tempHome, { recursive: true, force: true });
  return { kept: false, keychainHash };
}

export async function runQaClean(argv = process.argv.slice(2)) {
  const options = parseQaArgs(argv);
  if (!(await exists(options.app))) {
    throw new Error(`Missing app binary at ${options.app}. Build it first with pnpm package:dev.`);
  }
  const tempHome = await prepareTempHome({ ssh: options.ssh });
  const env = buildCleanEnv(process.env, tempHome);
  process.stdout.write(`Starting clean QA profile at ${tempHome}\n${CHROME_NOTICE}\n`);
  try {
    await new Promise((done, reject) => {
      const child = spawn(options.app, [], { env, stdio: "inherit" });
      const stop = () => child.kill("SIGTERM");
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      child.once("error", reject);
      child.once("close", (code, signal) => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        if (code === 0 || signal === "SIGTERM" || signal === "SIGINT") done();
        else reject(new Error(`QA app exited (${signal ?? code}).`));
      });
    });
  } finally {
    const result = await cleanupTempHome(tempHome, { keep: options.keep });
    if (result.kept) {
      process.stdout.write(`Kept clean QA profile at ${tempHome}\n`);
    } else {
      process.stdout.write(`Removed clean QA profile at ${tempHome}\n`);
    }
  }
}

if (import.meta.main) {
  runQaClean().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
