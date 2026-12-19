import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import { dirname, join } from "node:path";

function sourceKind(stat) {
  if (stat.isSymbolicLink()) return "link";
  if (!stat.isFile()) return "directory";
  return stat.mode & 0o111 ? "executable" : "file";
}

async function sourceContents(path, kind) {
  if (kind === "link") return readlink(path);
  if (kind === "directory") return "directory";
  return readFile(path);
}

export async function sourceFiles(cwd = process.cwd()) {
  const git = (args) =>
    spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const revision = git(["rev-parse", "--verify", "HEAD"]);
  const state = git(["status", "--porcelain", "--untracked-files=normal"]);
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"]);
  if (listed.status !== 0) throw Error("Cannot identify verification source files");
  const hash = createHash("sha256");
  const files = new Map();
  for (const path of [...new Set(listed.stdout.split("\0").filter(Boolean))].sort()) {
    let digest;
    let kind = "missing";
    const full = join(cwd, path);
    try {
      kind = sourceKind(await lstat(full));
      const contents = await sourceContents(full, kind);
      digest = createHash("sha256").update(contents).digest("hex");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      digest = "missing";
    }
    files.set(path, { kind, sha256: digest });
    hash.update(path).update("\0").update(kind).update("\0").update(digest).update("\0");
  }
  return {
    files,
    stamp: {
      revision: revision.stdout.trim() || "local",
      dirty: state.status !== 0 || Boolean(state.stdout.trim()),
      sourceSha256: hash.digest("hex"),
    },
  };
}

export async function sourceStamp(cwd = process.cwd()) {
  return (await sourceFiles(cwd)).stamp;
}

export async function locateRustSources(manifest, rows) {
  const root = dirname(manifest);
  const functions = new Map();
  for (const directory of ["src", "tests"]) {
    const folder = join(root, directory);
    let files;
    try {
      files = await readdir(folder, { recursive: true, withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of files.filter((file) => file.isFile() && file.name.endsWith(".rs"))) {
      const file = join(entry.parentPath, entry.name);
      const lines = (await readFile(file, "utf8")).split("\n");
      for (const [i, text] of lines.entries()) {
        const match = text.match(/^\s*(?:async\s+)?fn\s+([A-Za-z0-9_]+)\s*\(/u);
        if (!match) continue;
        const found = functions.get(match[1]) ?? [];
        found.push({ sourceFile: file, line: i + 1 });
        functions.set(match[1], found);
      }
    }
  }
  return rows.map((row) => {
    const found = functions.get(row.name.split("::").at(-1)) ?? [];
    const location =
      found.find((p) => p.sourceFile === row.file) ?? (found.length === 1 ? found[0] : null);
    return location ? { ...row, ...location } : row;
  });
}
