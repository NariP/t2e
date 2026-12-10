import assert from "node:assert/strict";
import { test } from "node:test";
import { withKeys } from "../src/lib/keys.ts";

test("keys follow content, repeated content gets an occurrence suffix", () => {
  const rows = withKeys(["a", "b", "a"], (s) => s);
  assert.deepEqual(
    rows.map((r) => r.key),
    ["a#0", "b#0", "a#1"],
  );
  assert.deepEqual(
    rows.map((r) => r.item),
    ["a", "b", "a"],
  );
});

test("inserting a different item keeps the keys of the others", () => {
  const before = withKeys(["x", "y"], (s) => s).map((r) => r.key);
  const after = withKeys(["new", "x", "y"], (s) => s).map((r) => r.key);
  assert.deepEqual(after.slice(1), before);
});
