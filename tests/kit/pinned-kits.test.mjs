import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const approved = "e7ef131b1cf8c7785fc85ec84a76e3e54f161d88";
const kits = [
  {
    folder: "agent-kit-task-queue",
    files: ["Cargo.toml", "LICENSE", "NOTICE", "src/lib.rs"],
    changed: ["src/lib.rs"],
  },
  {
    folder: "agent-kit-ui",
    files: [
      "LICENSE",
      "NOTICE",
      "src/catalog.d.mts",
      "src/catalog.mjs",
      "src/graph.d.mts",
      "src/graph.mjs",
    ],
  },
];

test("pinned queue and UI kit sources match the approved commit, file list and content hashes", async () => {
  for (const { folder, files, changed } of kits) {
    const root = new URL(`../../vendor/${folder}/`, import.meta.url);
    const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
    assert.equal(manifest.commit, approved, folder);
    assert.deepEqual(Object.keys(manifest.files).sort(), files, folder);
    if (changed) assert.deepEqual(Object.keys(manifest.localChanges), changed, folder);
    else assert.deepEqual(manifest.localChanges, [], folder);
    for (const [file, hash] of Object.entries(manifest.files)) {
      assert.equal(
        createHash("sha256")
          .update(await readFile(new URL(file, root)))
          .digest("hex"),
        hash,
        `${folder}/${file}`,
      );
    }
  }
});
