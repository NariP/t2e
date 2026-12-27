import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MEMORY_RESET_REQUEST,
  STORAGE_REQUEST,
  filterSlash,
  matchSlash,
  slashCommands,
  slashRequest,
} from "../src/lib/slash-commands.ts";
import { textFor } from "../src/lib/translation.ts";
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
  assert.equal(filterSlash("/", textFor("ko")).length, slashCommands.length);
  assert.ok(filterSlash("/mem", textFor("ko")).some((c) => c.name === "memory"));
  assert.ok(filterSlash("/날씨", textFor("ko")).some((c) => c.name === "weather"));
  assert.equal(new Set(slashCommands.map((c) => c.name)).size, slashCommands.length);
});
test("/storage and /memory-reset turn into requests while panel commands send nothing", () => {
  assert.equal(slashRequest(" /storage "), STORAGE_REQUEST(textFor("ko")));
  assert.equal(slashRequest(" /memory-reset "), MEMORY_RESET_REQUEST(textFor("ko")));
  assert.equal(slashRequest("/usage"), null);
  assert.equal(slashRequest("/storage now"), null);
  assert.ok(filterSlash("/저장", textFor("ko")).some((c) => c.name === "storage"));
  assert.ok(filterSlash("/세척", textFor("ko")).some((c) => c.name === "memory-reset"));
});
