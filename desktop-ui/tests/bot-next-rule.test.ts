import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("bots are shown the exact suggestion button format and the suggest mode asks for it", () => {
  const rules = read("../../src-tauri/src/today/bot_context.rs");
  const example = /```t2e-next (\{.*?\}) ```/u.exec(rules)?.[1];
  assert.ok(example, "example block");
  const { options } = JSON.parse(example);
  assert.deepEqual(
    options.map((option: { type: string }) => option.type),
    ["reply", "bot_run"],
  );
  assert.deepEqual(Object.keys(options[0]), ["label", "type", "prompt"]);
  assert.deepEqual(Object.keys(options[1]), [
    "label",
    "type",
    "botId",
    "projectId",
    "tier",
    "prompt",
  ]);
  const suggest = /"Proactivity: suggest\.[^"]*"/u.exec(read("../../src-tauri/src/today/bots.rs"));
  assert.match(suggest?.[0] ?? "", /t2e-next/);
});

test("next steps are multi-select unless the whole question asks for a single choice", () => {
  for (const file of [
    "../../src-tauri/src/today/bot_context.rs",
    "../../integrations/agent-bridge/app-tools.ts",
  ]) {
    const guidance = read(file)
      .split("\n")
      .find((line) => line.includes("t2e-next"));
    assert.match(guidance ?? "", /"exclusive":\s*true/);
    assert.match(guidance ?? "", /yes\/no|A\/B/i);
  }
});
