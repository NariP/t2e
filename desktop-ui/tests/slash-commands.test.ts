import assert from "node:assert/strict";
import { test } from "node:test";
import { filterSlash, matchSlash, slashCommands } from "../src/lib/slash-commands.ts";
test("slash commands resolve exact names; ordinary prompts and unknown commands remain distinct", () => {
  assert.equal(matchSlash("일을 해줘"), null);
  assert.equal(matchSlash("/unknown"), undefined);
  assert.equal(
    matchSlash(" /USAGE "),
    slashCommands.find((c) => c.name === "usage"),
  );
  assert.equal(matchSlash("/browser https://example.com"), undefined);
});
test("launcher searches command names and Korean labels", () => {
  assert.equal(filterSlash("/").length, slashCommands.length);
  assert.ok(filterSlash("/mem").some((c) => c.name === "memory"));
  assert.ok(filterSlash("/날씨").some((c) => c.name === "weather"));
  assert.equal(new Set(slashCommands.map((c) => c.name)).size, slashCommands.length);
});
