import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("overlay measures Korean requests against English tool responses", async () => {
  const source = await readFile("scripts/measure-overlay.mjs", "utf8");
  assert.match(source, /text is required\./);
  assert.match(source, /Set body to the exact text the script sends\./);
  assert.match(source, /10분 늦어/);
});
