import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type EngineCommand,
  filterEngineCommands,
  mergeEngineCommands,
  resolveEngineCommand,
} from "../src/lib/engine-commands.ts";
const skill = (name: string, enabled = true): EngineCommand => ({
  name,
  enabled,
  insert: `/${name} `,
  description: "검색 스킬",
});
test("installed namespaced skills accept spaced, short and full names without losing arguments", () => {
  const list = [skill("insane-search:insane-search")];
  assert.equal(filterEngineCommands("/insane search", list).length, 1);
  for (const prefix of ["/insane search", "/insane-search", "/insane-search:insane-search"]) {
    const resolved = resolveEngineCommand(`${prefix} GitHub 도구\n비교해줘`, list);
    assert.equal(resolved?.text, "/insane-search:insane-search GitHub 도구\n비교해줘");
    assert.equal(resolved?.args, "GitHub 도구\n비교해줘");
  }
});
test("Codex preserves its native skill token", () => {
  const list = [
    { ...skill("insane-search:insane-search"), insert: "$insane-search:insane-search " },
  ];
  assert.equal(
    resolveEngineCommand("/insane search query", list)?.text,
    "$insane-search:insane-search query",
  );
  assert.equal(
    resolveEngineCommand("$insane-search:insane-search query", list)?.text,
    "$insane-search:insane-search query",
  );
});
test("disabled, unknown, and ambiguous aliases never invoke a different skill", () => {
  assert.equal(
    resolveEngineCommand("/insane search query", [skill("insane-search:insane-search", false)]),
    null,
  );
  assert.equal(
    resolveEngineCommand("/insane-searcher query", [skill("insane-search:insane-search")]),
    null,
  );
  const list = [skill("one:search"), skill("two:search")];
  assert.equal(resolveEngineCommand("/search query", list), null);
  assert.equal(resolveEngineCommand("/two:search query", list)?.text, "/two:search query");
  assert.equal(resolveEngineCommand("ordinary prompt", list), null);
});

test("mergeEngineCommands combines skills with runner built-in/custom commands and separates $ vs /", () => {
  const claude = mergeEngineCommands(
    [
      {
        name: "clear",
        insert: "/clear",
        enabled: true,
        description: "Clear session",
        kind: "command",
      },
      {
        name: "release-notes",
        insert: "/release-notes",
        enabled: true,
        description: "dup",
        kind: "command",
      },
    ],
    [{ name: "release-notes", enabled: true }],
    "claude",
  );
  assert.deepEqual(
    claude.map((c) => [c.insert, c.kind]),
    [
      ["/release-notes", "skill"],
      ["/clear", "command"],
    ],
  );

  const codex = mergeEngineCommands(
    [
      {
        name: "triage",
        insert: "/prompts:triage",
        enabled: true,
        description: "Triage bugs",
        kind: "command",
      },
    ],
    [{ name: "ship-check", enabled: true }],
    "codex",
  );
  assert.deepEqual(
    filterEngineCommands("$", codex).map((c) => c.insert),
    ["$ship-check"],
  );
  assert.deepEqual(
    filterEngineCommands("/prompts:triage", codex).map((c) => c.insert),
    ["/prompts:triage"],
  );
  assert.equal(
    resolveEngineCommand("/prompts:triage issue 7", codex)?.text,
    "/prompts:triage issue 7",
  );
  assert.equal(resolveEngineCommand("/triage issue 7", codex)?.text, "/prompts:triage issue 7");
});
