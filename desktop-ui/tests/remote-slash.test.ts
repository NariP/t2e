import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { phoneRoute } from "../src/lib/phone-panels.ts";
import { phoneCommand, phoneCommands } from "../src/lib/remote-slash.ts";
import { slashCommands } from "../src/lib/slash-commands.ts";

test("phone commands reuse the desktop names, labels and descriptions", () => {
  const names = phoneCommands.map((c) => c.name);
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
  for (const command of phoneCommands) {
    const desktop = slashCommands.find((c) => c.name === command.name);
    if (!desktop) {
      assert.ok(["archive", "handoff"].includes(command.name), command.name);
      continue;
    }
    assert.equal(command.label, desktop.label);
    assert.equal(command.description, desktop.description);
  }
});

test("a typed phone command resolves by its first word only", () => {
  assert.equal(phoneCommand("/rename New title")?.name, "rename");
  assert.equal(phoneCommand("/INBOX")?.run, "page");
  assert.deepEqual(
    ["/memory", "/todo", "/changes"].map((text) => phoneCommand(text)?.run),
    ["panel", "panel", "code"],
  );
  assert.equal(phoneCommand("/memory")?.panel, "memory");
  assert.equal(phoneCommand("/terminal"), undefined);
  assert.equal(phoneCommand("rename"), undefined);
  assert.ok(phoneCommand("/storage")?.prompt);
});

test("a bot row scrolls with the list and only a long press reorders it", () => {
  const css = readFileSync(
    resolve(import.meta.dirname, "../src/components/bot-roster.css"),
    "utf8",
  );
  const rule = css.match(/\.bot-roster-row\.draggable\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /touch-action:\s*pan-y/);
});
