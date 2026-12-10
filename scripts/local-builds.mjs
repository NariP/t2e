import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function withPublishLock(dir, work) {
  const db = new DatabaseSync(join(dir, "publish.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout=60000; BEGIN IMMEDIATE");
    const result = work();
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}
function area(root, kind) {
  const dir = join(root, ".out", "local-builds", kind);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function pending(dir) {
  const stage = mkdtempSync(join(dir, "pending-"));
  writeFileSync(join(stage, "owner-pid"), String(process.pid));
  return stage;
}
function trimAbandoned(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^pending-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const path = join(dir, entry.name);
    const marker = join(path, "owner-pid");
    if (!existsSync(marker) || !lstatSync(marker).isFile()) continue;
    const pid = Number(readFileSync(marker, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") rmSync(path, { recursive: true });
    }
  }
}
export async function publishWeb(root, build, kind = "web") {
  if (kind !== "web" && kind !== "preview") throw Error("Unknown web build.");
  const dir = area(root, kind);
  const stage = pending(dir);
  const site = join(stage, "site");
  mkdirSync(site);
  const output = kind === "preview" ? join(root, ".out", "ui-preview", "site") : join(root, "dist");
  mkdirSync(dirname(output), { recursive: true });
  try {
    await build(site);
    if (!lstatSync(join(site, "index.html")).isFile()) throw Error("Missing built index.html.");
    withPublishLock(dir, () => {
      trimAbandoned(dir);
      const previous = join(dir, "previous");
      if (existsSync(previous)) {
        if (!existsSync(output)) renameSync(previous, output);
        else rmSync(previous, { recursive: true });
      }
      if (existsSync(output)) renameSync(output, previous);
      try {
        renameSync(site, output);
      } catch (error) {
        if (existsSync(previous)) renameSync(previous, output);
        throw error;
      }
      rmSync(previous, { recursive: true, force: true });
    });
    return output;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
export function appInUse(app) {
  const result = spawnSync("/usr/sbin/lsof", ["-t", join(app, "Contents/MacOS/t2e")], {
    encoding: "utf8",
    timeout: 8000,
  });
  return Boolean(result.error || result.signal || result.status !== 1 || result.stderr?.trim());
}
export async function publishDesktop(root, app, inUse = appInUse) {
  if (basename(app) !== "t2e.app" || !lstatSync(join(app, "Contents/MacOS/t2e")).isFile())
    throw Error("Missing built t2e.app.");
  const dir = area(root, "desktop");
  const id = randomUUID();
  const name = `build-${id}`;
  const stage = pending(dir);
  const output = join(dir, name, "t2e.app");
  try {
    const copy = join(stage, "t2e.app");
    if (process.platform === "darwin") {
      const result = spawnSync("/usr/bin/ditto", [app, copy], { encoding: "utf8" });
      if (result.status !== 0) throw result.error ?? Error(result.stderr);
    } else cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(stage, "build-id"), id);
    withPublishLock(dir, () => {
      trimAbandoned(dir);
      renameSync(stage, join(dir, name));
      const next = join(dir, `.latest-${id}`);
      symlinkSync(join(name, "t2e.app"), next);
      renameSync(next, join(dir, "latest.app"));
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (
          !entry.isDirectory() ||
          entry.name === name ||
          !/^build-[0-9a-f-]{36}$/.test(entry.name)
        )
          continue;
        const old = join(dir, entry.name);
        const marker = join(old, "build-id");
        if (
          !existsSync(marker) ||
          !lstatSync(marker).isFile() ||
          `build-${readFileSync(marker, "utf8")}` !== entry.name
        )
          continue;
        if (!inUse(join(old, "t2e.app"))) rmSync(old, { recursive: true });
      }
    });
    return output;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
