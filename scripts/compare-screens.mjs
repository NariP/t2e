import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const base = process.argv[2] ?? "main";
const out = join(root, ".out/screens");
const before = join(tmpdir(), `t2e-screens-${process.pid}`);
const run = (cwd, ...args) => execFileSync(args[0], args.slice(1), { cwd, stdio: "inherit" });

function capture(cwd, name, reference = "") {
  const pages = join(out, `${name}-build`);
  run(
    cwd,
    join(root, "node_modules/.bin/vite"),
    ...["build", "--config", "desktop-ui/vite.config.ts", "--mode", "preview"],
    ...["--logLevel", "error", "--outDir", pages],
  );
  const pictures = join(out, name);
  mkdirSync(pictures, { recursive: true });
  execFileSync(
    process.execPath,
    ["tests/desktop/style-comparison.mjs", join(out, `${name}.json`), reference, pages],
    { cwd: root, stdio: "inherit", env: { ...process.env, T2E_SCREENS: pictures } },
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
try {
  run(root, "git", "worktree", "add", "--detach", "--quiet", before, base);
  for (const name of ["node_modules", "desktop-ui/node_modules"])
    if (existsSync(join(root, name))) symlinkSync(join(root, name), join(before, name));
  capture(before, "before");
  capture(root, "after", join(out, "before.json"));
} catch (error) {
  if (typeof error.status !== "number") throw error;
  process.exitCode = error.status;
} finally {
  run(root, "git", "worktree", "remove", "--force", before);
  for (const name of ["before-build", "after-build"])
    rmSync(join(out, name), { recursive: true, force: true });
}
console.log(`Pictures: ${out}/before and ${out}/after`);
