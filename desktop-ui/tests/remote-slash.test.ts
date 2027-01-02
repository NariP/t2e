import assert from "node:assert/strict";
import test from "node:test";
import { phoneRoute } from "../src/lib/phone-panels.ts";
import { phoneCommand, phoneCommands } from "../src/lib/remote-slash.ts";
import { listedSlashCommands, slashCommands } from "../src/lib/slash-commands.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

test("phone commands reuse the desktop names, labels and descriptions", () => {
  const ko = textFor("ko");
  const names = phoneCommands(ko).map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of [
    "create",
    "workflow",
    "resume",
    "rename",
    "artifacts",
    "memory",
    "inbox",
    "deployments",
    "changes",
    "storage",
    "new",
    "todo",
  ])
    assert.ok(names.includes(name), name);
  for (const name of ["terminal", "simulator", "settings", "chrome"])
    assert.ok(!names.includes(name), name);
  for (const desktop of slashCommands) {
    if (!("panel" in desktop)) continue;
    assert.equal(names.includes(desktop.name), !!phoneRoute(desktop.panel), desktop.name);
  }
  for (const command of phoneCommands(ko)) {
    const desktop = listedSlashCommands(ko).find((c) => c.name === command.name);
    if (!desktop) {
      assert.ok(["archive", "handoff"].includes(command.name), command.name);
      continue;
    }
    assert.equal(command.label, desktop.label);
    assert.equal(command.description, desktop.description);
  }
});

test("a typed phone command resolves by its first word only", () => {
  assert.equal(phoneCommand("/rename New title", textFor("ko"))?.name, "rename");
  assert.equal(phoneCommand("/INBOX", textFor("ko"))?.run, "page");
  assert.deepEqual(
    ["/memory", "/todo", "/changes"].map((text) => phoneCommand(text, textFor("ko"))?.run),
    ["panel", "panel", "code"],
  );
  assert.equal(phoneCommand("/memory", textFor("ko"))?.panel, "memory");
  assert.equal(phoneCommand("/terminal", textFor("ko")), undefined);
  assert.equal(phoneCommand("rename", textFor("ko")), undefined);
  assert.ok(phoneCommand("/storage", textFor("ko"))?.prompt);
});

test("phone-only commands", () => {
  const run = (t: Text) =>
    phoneCommands(t)
      .filter((c) => ["archive", "handoff"].includes(c.name))
      .map((c) => [c.label, c.description]);
  assert.deepEqual(run(textFor("ko")), [
    ["대화 보관", "이 대화를 보관함으로 옮기기"],
    ["결과 전달", "다른 프로젝트에 결과 전달"],
  ]);
  assert.deepEqual(run(textFor("en")), [
    ["Archive the chat", "Move this chat to the archive"],
    ["Hand off results", "Send results to another project"],
  ]);
});
