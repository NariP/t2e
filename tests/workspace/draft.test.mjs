import assert from "node:assert/strict";
import test from "node:test";
import { createDraftWriter } from "../../src/features/workspace/draft.ts";

test("switching conversations flushes the last draft and overlapping writes cannot revert it", async () => {
  const writes = [];
  let unblock;
  const writer = createDraftWriter(
    async (id, text) => {
      writes.push([id, text]);
      if (text === "first")
        await new Promise((resolve) => {
          unblock = resolve;
        });
    },
    () => {},
    10000,
  );
  writer.change("a", "first");
  const first = writer.flush("a");
  await new Promise((resolve) => setImmediate(resolve));
  writer.change("a", "intermediate");
  writer.change("a", "last");
  const last = writer.flush("a");
  writer.change("b", "independent");
  await writer.flush("b");
  assert.deepEqual(writes, [
    ["a", "first"],
    ["b", "independent"],
  ]);
  unblock();
  await Promise.all([first, last]);
  assert.deepEqual(writes.at(-1), ["a", "last"]);
});
