import assert from "node:assert/strict";
import test from "node:test";
test("pinned UI graph and catalog work in independent host catalogs", async () => {
  const root = new URL("../../vendor/agent-kit-ui/", import.meta.url);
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
