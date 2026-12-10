import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildFixtureBinary, host } from "./desktop/fixture-host.mjs";

test("F08-17 opening a profile removes run credential folders left by a crashed run", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-git-routing-"));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const stale = join(root, "git-routing", "run-crashed");
  await mkdir(stale, { recursive: true });
  await writeFile(join(stale, "credential"), "password=synthetic-stale-token\n", { mode: 0o600 });
  await writeFile(join(root, "git-routing", "notes.txt"), "synthetic");
  const bridge = host(buildFixtureBinary("workspace-fixture"), root);
  t.after(async () => {
    await bridge.close();
    await rm(root, { recursive: true, force: true });
  });
  await bridge.invoke("read_profile_section", { section: "onboarding" });
  assert.equal(existsSync(stale), false);
  assert.equal(await readFile(join(root, "git-routing", "notes.txt"), "utf8"), "synthetic");
  assert.equal(await readFile(join(root, "fixture-marker"), "utf8"), "synthetic");
});
