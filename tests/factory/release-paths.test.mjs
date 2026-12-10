import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";

test("the public desktop packaging entry remaps checkout and registry paths in a linked Rust executable", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "public desktop build ")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = join(directory, "example checkout");
  const registry = join(directory, "example registry");
  const target = join(directory, "example target");
  await Promise.all([project, registry, target].map((p) => mkdir(p)));
  const dependency = join(registry, "source.rs");
  await writeFile(dependency, "pub const ORIGIN: &str = file!();");
  const main = join(project, "main.rs");
  await writeFile(
    main,
    `include!(${JSON.stringify(dependency)}); fn main() { println!("{} {}", file!(), ORIGIN); }`,
  );
  const tauri = join(directory, "tauri");
  await writeFile(
    tauri,
    '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.env.CARGO_ENCODED_RUSTFLAGS?.split("\\x1f") ?? []));\n',
    { mode: 0o755 },
  );
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const [node, script, ...args] = pkg.scripts["package:desktop"].split(" ");
  assert.equal(node, "node");
  const env = {
    ...process.env,
    PATH: [directory, process.env.PATH, join(homedir(), ".cargo", "bin")].join(delimiter),
    CARGO_HOME: registry,
    CARGO_TARGET_DIR: target,
    CARGO_ENCODED_RUSTFLAGS: ["--cfg", "build_example"].join("\x1f"),
  };
  const flags = JSON.parse(
    execFileSync(process.execPath, [resolve(script), ...args], { cwd: project, env }),
  );
  const executable = join(target, "demo");
  execFileSync("rustc", ["-O", ...flags, main, "-o", executable], { env });
  const paths = execFileSync(executable, { encoding: "utf8" });
  assert.ok(paths.includes("main.rs") && paths.includes("source.rs"));
  assert.ok(flags.includes("build_example"));
  const image = await readFile(executable);
  for (const location of [directory, homedir()])
    assert.equal(
      image.includes(Buffer.from(location)),
      false,
      "Compiler or linker exposed a private build location",
    );
});
