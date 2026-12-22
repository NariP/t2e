import assert from "node:assert/strict";
import test from "node:test";
import { createViewCache } from "../src/lib/code-view-cache.ts";

test("a reopened code view starts from what it showed last, and old places are dropped", () => {
  const kept = createViewCache<string, string>(2);
  assert.equal(kept.read("a"), null);
  kept.write("a", { changes: "list-a", path: "one.ts", pair: "diff-a" });
  kept.write("b", { changes: "list-b", path: "two.ts", pair: null });
  assert.deepEqual(kept.read("a"), { changes: "list-a", path: "one.ts", pair: "diff-a" });
  kept.write("a", { changes: "list-a2", path: "one.ts", pair: "diff-a2" });
  kept.write("c", { changes: "list-c", path: "", pair: null });
  assert.equal(kept.read("b"), null, "the place opened longest ago is forgotten");
  assert.equal(kept.read("a")?.changes, "list-a2");
  assert.equal(kept.read("c")?.changes, "list-c");
});
