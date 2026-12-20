import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";

const MIGRATIONS = new URL("../src-tauri/src/workspace/migrations/mod.rs", import.meta.url);

export function knownVersion() {
  const versions = readFileSync(MIGRATIONS, "utf8").matchAll(/\bversion:\s*(\d+)/gu);
  return Math.max(...[...versions].map(([, version]) => Number(version)));
}

export function workspaceVersion(db) {
  const { user_version: found } = db.prepare("PRAGMA user_version").get();
  const known = knownVersion();
  if (found > known)
    throw new Error(
      `This workspace was written by a newer version (${found}; this checkout knows ${known}).`,
    );
  return found;
}

async function metadata(path) {
  try {
    return await lstat(path);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
async function settings(root, name) {
  const file = join(root, "settings", `${name}.json`);
  const info = await metadata(file);
  if (!info) return null;
  if (!info.isFile()) throw new Error("Choose a regular file for development settings.");
  return JSON.parse(await readFile(file, "utf8"));
}
async function cloneAttachments(root, target) {
  const file = join(root, "media.sqlite3");
  if (!(await metadata(file))?.isFile()) {
    throw new Error("The workspace's attachment database is missing.");
  }
  const source = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  const copy = join(target, "media.sqlite3");
  try {
    await backup(source, copy);
  } finally {
    source.close();
  }
  const workspace = new DatabaseSync(join(target, "workspace.sqlite3"), { readOnly: true });
  try {
    workspace.prepare("ATTACH DATABASE ? AS media_store").run(copy);
    const missing = workspace
      .prepare(`SELECT EXISTS(
      SELECT 1 FROM (
        SELECT digest FROM media_links UNION SELECT digest FROM message_attachments
        UNION SELECT digest FROM media_drafts
      ) refs WHERE NOT EXISTS(SELECT 1 FROM media_store.media_objects o WHERE o.digest=refs.digest)
    ) AS missing`)
      .get();
    if (missing.missing) {
      throw new Error("Attachments changed during the copy. Start the copied profile again.");
    }
  } finally {
    workspace.close();
  }
}
async function cloneProfile(source, target) {
  const root = await realpath(source);
  const workspace = join(root, "workspace.sqlite3");
  const stat = await metadata(workspace);
  const settingsDir = await metadata(join(root, "settings"));
  if (!stat && !settingsDir) throw new Error("Choose an existing T2E profile directory.");
  if (stat) {
    if (!stat.isFile()) throw new Error("Choose a regular file for the workspace database.");
    const db = new DatabaseSync(workspace, { readOnly: true, allowExtension: false });
    let version;
    try {
      version = workspaceVersion(db);
      await backup(db, join(target, "workspace.sqlite3"));
    } finally {
      db.close();
    }
    if (version >= 29) await cloneAttachments(root, target);
    const copy = new DatabaseSync(join(target, "workspace.sqlite3"));

    try {
      if (workspaceVersion(copy) !== version)
        throw new Error("The copied workspace has another schema version.");
      const hasProfiles = copy
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runner_profiles'")
        .get();
      if (hasProfiles) copy.exec("UPDATE runner_profiles SET account_hint=''");
    } finally {
      copy.close();
    }
  }
  if (!settingsDir) return;
  if (!settingsDir.isDirectory())
    throw new Error("Development settings must be in a local folder.");
  const out = join(target, "settings");
  await mkdir(out, { mode: 0o700 });
  const org = await settings(root, "organizations");
  if (org) {
    await writeFile(
      join(out, "organizations.json"),
      JSON.stringify({
        organizations: org.organizations.map(({ id, name, color }) => ({ id, name, color })),
        current: org.current ?? null,
        accounts: [],
        defaults: [],
      }),
      { mode: 0o600 },
    );
  }
  const guide = await settings(root, "onboarding");
  if (guide)
    await writeFile(
      join(out, "onboarding.json"),
      JSON.stringify({
        language: ["en", "ko"].includes(guide.language) ? guide.language : null,
        runner: null,
        guideFinished: false,
        chrome: {},
      }),
      { mode: 0o600 },
    );
}
export async function withDevProfile(source, run) {
  const root = await mkdtemp(join(tmpdir(), "t2e-dev-"));
  try {
    if (source) await cloneProfile(source, root);
    return await run({ T2E_PROFILE_ROOT: root, T2E_DEV_INSTANCE: "1" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
function launch(env) {
  return new Promise((done, reject) => {
    const cmd = spawn("pnpm", ["exec", "tauri", "dev"], {
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    const stop = () => {
      cmd.kill("SIGTERM");
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    cmd.once("error", reject);
    cmd.once("close", (code, signal) => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      if (code === 0 || signal === "SIGTERM" || signal === "SIGINT") done();
      else reject(new Error(`Development app exited (${signal ?? code}).`));
    });
  });
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 0 && !(args.length === 2 && args[0] === "--source"))
    throw new Error("Usage: pnpm dev:profile [--source existing-profile]");
  await withDevProfile(args[1], launch);
}
