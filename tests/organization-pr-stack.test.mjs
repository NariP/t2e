import assert from "node:assert/strict";
import test from "node:test";
import {
  planStack,
  repositoryFromOrigin,
} from "../desktop-ui/src/features/organizations/pr-stack.ts";
const pr = (number, head, base, merged = false) => ({
  number,
  title: head,
  state: merged ? "closed" : "open",
  merged,
  head,
  headSha: String(number).padStart(40, "0"),
  base,
  baseSha: "a".repeat(40),
});
test("stack cards follow ancestry across merged parents and stop on cycles and unknown heads", () => {
  const rows = [
    pr(8, "other", "main"),
    pr(2, "child", "parent"),
    pr(1, "parent", "main", true),
    pr(3, "next", "child"),
  ];
  assert.deepEqual(
    planStack(rows, "child").map((p) => p.number),
    [1, 2, 3],
  );
  assert.equal(repositoryFromOrigin("https://github.com/example/demo.git"), "example/demo");
  for (const url of [
    "https://example.invalid/example/demo.git",
    "https://github.com/../demo.git",
    "https://u:p@github.com/example/demo",
  ])
    assert.equal(repositoryFromOrigin(url), null);
  assert.deepEqual(planStack(rows, "lost"), []);
  assert.throws(() => planStack([pr(2, "a", "b"), pr(1, "b", "a")], "b"), /cycle/i);
});
