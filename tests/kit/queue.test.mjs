import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
test("pinned queue source and packaging notices match the approved consumer commit", async () => {
  const root = new URL("../../vendor/agent-kit-task-queue/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
  assert.equal(manifest.commit, "e7ef131b1cf8c7785fc85ec84a76e3e54f161d88");
  assert.deepEqual(Object.keys(manifest.files).sort(), [
    "Cargo.toml",
    "LICENSE",
    "NOTICE",
    "src/lib.rs",
  ]);
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.equal(
      createHash("sha256")
        .update(await readFile(new URL(file, root)))
        .digest("hex"),
      hash,
    );
  }
});
