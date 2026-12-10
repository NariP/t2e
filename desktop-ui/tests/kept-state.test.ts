import assert from "node:assert/strict";
import test from "node:test";
import { dropKept, onKeptDrop, readKept, writeKept } from "../src/lib/kept-state.ts";

test("a kept value outlives its reader and is removed with its panel", () => {
  writeKept("conv-1:polish/draft", "쓰다 만 글", "");
  assert.equal(readKept("conv-1:polish/draft", ""), "쓰다 만 글");
  writeKept("conv-1:browser/draft", "다른 패널", "");
  dropKept("conv-1:polish");
  assert.equal(readKept("conv-1:polish/draft", ""), "");
  assert.equal(readKept("conv-1:browser/draft", ""), "다른 패널");
});
test("dropping a panel runs the cleanup registered for a value name", () => {
  const closed: string[] = [];
  onKeptDrop<string[]>("tabs", (tabs) => closed.push(...tabs));
  writeKept("conv-2:browser/tabs", ["a", "b"], []);
  writeKept("conv-22:browser/tabs", ["c"], []);
  dropKept("conv-2:browser");
  assert.deepEqual(closed, ["a", "b"]);
  assert.deepEqual(readKept("conv-22:browser/tabs", []), ["c"]);
});
