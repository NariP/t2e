import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
export async function packageSource() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const output = join(root, ".out");
  await mkdir(output, { recursive: true });
  const tmp = await mkdtemp(join(output, "candidate-"));
  try {
    const list = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, encoding: "utf8" },
    );
    const names = list.split("\0").filter(Boolean).sort();
    for (const name of names) {
      if (
        /^(?:plans|\.out|\.agents|\.claude|\.codex|\.gemini)\/|(?:^|\/)(?:AGENTS|GOAL|SPEC|CLAUDE|GEMINI)\.md$|(?:^|\/)\.env(?:\.|$)|\.(?:key|pem|p12|p8)$/iu.test(
          name,
        )
      )
        throw new Error(`Private file in candidate: ${name}`);
      if (!(await lstat(join(root, name))).isFile())
        throw new Error(`Review non-file entry: ${name}`);
    }
    const archive = join(tmp, "t2e-source.tar.gz");
    execFileSync("tar", ["-czf", archive, "--no-mac-metadata", "--null", "-T", "-"], {
      cwd: root,
      input: `${names.join("\0")}\0`,
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const target = join(output, "t2e-source.tar.gz");
    await rename(archive, target);
    return target;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
if (import.meta.main) process.stdout.write(`${await packageSource()}\n`);
