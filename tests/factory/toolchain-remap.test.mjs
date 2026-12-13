import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function runWithFakeCargo(args, envExtra = {}) {
  const dir = await mkdtemp(join(tmpdir(), "t2e-toolchain-remap-"));
  try {
    const fakeCargo = join(dir, "cargo");
    await writeFile(fakeCargo, "#!/bin/sh\nprintf '%s' \"$CARGO_ENCODED_RUSTFLAGS\"\n");
    await chmod(fakeCargo, 0o755);
    return execFileSync(process.execPath, ["scripts/toolchain.mjs", "cargo", ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        CARGO_HOME: join(homedir(), ".cargo"),
        CARGO_ENCODED_RUSTFLAGS: "",
        RUSTFLAGS: "",
        ...envExtra,
        PATH: `${dir}:${process.env.PATH ?? ""}`,
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("cargo build --release remaps private home and cargo paths", async () => {
  const flags = await runWithFakeCargo(["build", "--release"]);
  assert.match(flags, /--remap-path-prefix/);
  assert.ok(flags.includes(`${homedir()}=/build/home`), flags);
  assert.ok(flags.includes(`${join(homedir(), ".cargo")}=/build/cargo`), flags);
  if (process.platform === "darwin") {
    assert.ok(flags.includes("link-arg=-Wl,-S"), flags);
  }
});

test("debug cargo build does not inject release path remapping", async () => {
  const flags = await runWithFakeCargo(["build"]);
  assert.equal(flags, "");
});
