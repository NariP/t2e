import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bundle } from "../src/features/artifacts/author.ts";
import { addonDraftId, draftChanges, draftRows } from "../src/lib/addon-draft.ts";
import { textFor } from "../src/lib/translation.ts";

const addon = (header: string, items: string[]): Bundle => ({
  manifest: {
    schemaVersion: 1,
    packageId: "sample",
    name: "Sample",
    version: "1.0.0",
    kind: "addon",
    panels: [{ id: "list", title: "List", entry: "panels/list.json" }],
    headers: [{ id: "open", title: header, panel: "list", placement: "menu" }],
    scripts: ["scripts/sync.json"],
  },
  files: {
    "panels/list.json": { type: "list", items },
    "scripts/sync.json": { type: "steps", steps: ["Read", "Write"] },
  },
});

test("a draft card accepts only a block that holds an id and nothing else", () => {
  assert.equal(addonDraftId('{"id":"d1"}'), "d1");
  assert.equal(addonDraftId('{"id":"d1","name":"x"}'), null);
  assert.equal(addonDraftId('{"id":""}'), null);
  assert.equal(addonDraftId("not json"), null);
  assert.equal(addonDraftId(`{"id":"${"x".repeat(2000)}"}`), null);
});

test("a draft lists its screens, header entries, actions and steps in order", () => {
  assert.deepEqual(draftRows(addon("Open list", ["a"]), textFor("ko"), "ko"), [
    { label: "화면", value: "List" },
    { label: "헤더", value: "Open list (메뉴)" },
    { label: "동작", value: "Read → Write" },
  ]);
  assert.deepEqual(
    draftRows(
      {
        manifest: {
          schemaVersion: 1,
          packageId: "weekly",
          name: "Weekly",
          version: "1.0.0",
          kind: "workflow",
          steps: ["Collect", "Summarize"],
          calls: [{ connector: "c1", revision: 1, action: "list" }],
        },
        files: {},
      },
      textFor("ko"),
      "ko",
    ),
    [
      { label: "1단계", value: "Collect" },
      { label: "2단계", value: "Summarize" },
      { label: "커넥터 동작", value: "list" },
    ],
  );
});

test("a revision names what changed and stays empty when nothing did", () => {
  const before = addon("Open list", ["a"]);
  assert.deepEqual(draftChanges(before, addon("Open list", ["a"]), textFor("ko")), []);
  assert.deepEqual(draftChanges(before, addon("Reading list", ["a", "b"]), textFor("ko")), [
    "헤더 변경",
    "panels/list.json 수정",
  ]);
  const renamed = addon("Open list", ["a"]);
  renamed.manifest.name = "Sample two";
  renamed.manifest.version = "1.1.0";
  renamed.files = {
    "panels/list.json": { type: "list", items: ["a"] },
    "panels/extra.json": { type: "list", items: [] },
  };
  assert.deepEqual(draftChanges(before, renamed, textFor("ko")), [
    "이름: Sample → Sample two",
    "버전: 1.0.0 → 1.1.0",
    "panels/extra.json 추가",
    "scripts/sync.json 삭제",
  ]);
});
