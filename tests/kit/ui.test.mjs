import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
test("pinned UI graph and catalog work in independent host catalogs", async () => {
  const root = new URL("../../vendor/agent-kit-ui/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
  assert.equal(manifest.commit, "e7ef131b1cf8c7785fc85ec84a76e3e54f161d88");
  assert.deepEqual(manifest.localChanges, []);
  assert.deepEqual(Object.keys(manifest.files).sort(), [
    "LICENSE",
    "NOTICE",
    "src/catalog.d.mts",
    "src/catalog.mjs",
    "src/graph.d.mts",
    "src/graph.mjs",
  ]);
  for (const [path, sum] of Object.entries(manifest.files))
    assert.equal(
      createHash("sha256")
        .update(await readFile(new URL(path, root)))
        .digest("hex"),
      sum,
    );
  const { catalogSchema } = await import(new URL("src/catalog.mjs", root));
  const { indexElements } = await import(new URL("src/graph.mjs", root));
  for (const type of ["text", "caption"]) {
    const spec = catalogSchema({
      [type]: { props: { text: { type: "string" } }, required: ["text"] },
    });
    assert.equal(spec.items.anyOf[0].properties.type.const, type);
    const graph = indexElements([
      { id: "first", type, children: ["second"] },
      { id: "second", type },
    ]);
    assert.deepEqual(
      graph.roots.map((x) => x.id),
      ["first"],
    );
    assert.deepEqual(
      graph.children(graph.roots[0]).map((x) => x.id),
      ["second"],
    );
  }
});
