import { execFileSync, spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const git = (...args) =>
  execFileSync("git", ["--literal-pathspecs", ...args], { maxBuffer: 16 * 1024 * 1024 });
const staged = git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
  .toString()
  .split("\0")
  .filter((file) => /\.(?:[cm]?[jt]sx?|json|css|rs)$/u.test(file));
const rustFiles = staged.filter((file) => file.endsWith(".rs"));
const biomeFiles = staged.filter((file) => !file.endsWith(".rs"));
const entries = new Map();
const cwd = await mkdtemp(join(tmpdir(), "staged-check-"));
try {
  const env = { ...process.env };
  for (const key of git("rev-parse", "--local-env-vars").toString().split(/\s+/u)) delete env[key];
  const run = (program, args) => {
    const result = spawnSync(program, args, { cwd, env, stdio: "inherit" });
    if (result.status !== 0) throw result.error ?? Error(`${program} exited ${result.status}`);
  };
  for (const file of staged) {
    const stat = git("ls-files", "--stage", "-z", "--", file).toString();
    const entry = stat.match(/^(100[67][45][45]) ([a-f0-9]+) 0\t/u);
    if (!entry) continue;
    const original = git("cat-file", "blob", entry[2]);
    const working = await lstat(file).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const whole = working?.isFile() && (await readFile(file)).equals(original);
    entries.set(file, { original, whole });
    const copy = join(cwd, file);
    await mkdir(dirname(copy), { recursive: true });
    await writeFile(copy, original);
  }
  const config = (file) => {
    const indexed = git("ls-files", "--", file).length;
    return indexed ? git("show", `:${file}`) : null;
  };
  const supported = (files) => files.filter((file) => entries.has(file));
  if (supported(biomeFiles).length) {
    run("git", ["init", "--quiet", "--template="]);
    for (const name of ["biome.json", ".gitignore"]) {
      const contents = config(name) ?? (await readFile(name).catch(() => null));
      if (contents) await writeFile(join(cwd, name), contents);
    }
    run("git", ["--literal-pathspecs", "add", "--force", "--", ...supported(biomeFiles)]);
    run(resolve("node_modules/.bin/biome"), [
      "check",
      "--staged",
      "--write",
      "--no-errors-on-unmatched",
    ]);
  }
  if (supported(rustFiles).length) {
    const manifest = join(cwd, "Cargo.toml");
    const bins = supported(rustFiles).map(
      (file, i) => `[[bin]]\nname = "staged-${i}"\npath = ${JSON.stringify(file)}\n`,
    );
    await writeFile(
      manifest,
      `[package]\nname = "staged"\nversion = "0.0.0"\nedition = "2021"\nautobins = false\n${bins.join("\n")}`,
    );
    run("cargo", ["fmt", "--manifest-path", manifest, "--", "--config", "skip_children=true"]);
  }
  const fixes = [];
  for (const [file, { original, whole }] of entries) {
    const formatted = await readFile(join(cwd, file));
    if (formatted.equals(original)) continue;
    if (!whole) throw Error(`Staged lines need formatting in partially staged file ${file}`);
    if (!git("show", `:${file}`).equals(original) || !(await readFile(file)).equals(original))
      throw Error(`File changed during the commit check: ${file}`);
    fixes.push({ file, formatted });
  }
  if (fixes.length) {
    for (const { file, formatted } of fixes) await writeFile(file, formatted);
    git("add", "--", ...fixes.map(({ file }) => file));
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
