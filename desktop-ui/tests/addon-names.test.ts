import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { addonName, addonTitle } from "../src/features/addons/names.ts";
import type { Bundle } from "../src/features/artifacts/author.ts";
import { reviewedAddon } from "../src/features/artifacts/reviewed.ts";
import { draftChanges, draftRows } from "../src/lib/addon-draft.ts";
import { textFor } from "../src/lib/translation.ts";

const addon = (): Bundle => ({
  manifest: {
    schemaVersion: 1,
    packageId: "reports",
    name: "Reports",
    names: { ko: "보고서" },
    version: "1.0.0",
    kind: "addon",
    panels: [
      { id: "list", title: "Reports", titles: { ko: "보고서 목록" }, entry: "views/list.json" },
    ],
    headers: [{ id: "open", title: "Open reports", titles: { ko: "보고서 열기" }, panel: "list" }],
    scripts: [],
  },
  files: { "views/list.json": { type: "list", items: ["Weekly"] } },
});

test("an add-on shows its name and titles in the display language and its default otherwise", () => {
  const { manifest } = addon();
  const panel = manifest.panels?.[0];
  const header = manifest.headers?.[0];
  assert.ok(panel && header);
  assert.equal(addonName(manifest, "ko"), "보고서");
  assert.equal(addonName(manifest, "en"), "Reports");
  assert.equal(addonTitle(panel, "ko"), "보고서 목록");
  assert.equal(addonTitle(panel, "en"), "Reports");
  assert.equal(addonTitle(header, "ko"), "보고서 열기");
  assert.equal(addonName({ name: "Plain" }, "ko"), "Plain");
  assert.equal(addonTitle({ title: "Plain", titles: { en: "Plain en" } }, "ko"), "Plain");
});

test("text for a language the app does not show is ignored and the default is shown", () => {
  const named = { name: "Reports", names: { ja: "レポート", "pt-BR": "Relatórios" } };
  assert.equal(addonName(named, "ko"), "Reports");
  assert.equal(addonName(named, "en"), "Reports");
  const titled = { title: "Reports", titles: { fr: "Rapports", ko: "보고서 목록" } };
  assert.equal(addonTitle(titled, "ko"), "보고서 목록");
  assert.equal(addonTitle(titled, "en"), "Reports");
});

test("a bundled add-on installed before it had per-language text is still recognised", () => {
  const shipped = addon();
  const matches = reviewedAddon(shipped.manifest, shipped.files);
  const before: Bundle = JSON.parse(
    JSON.stringify(addon(), (key, value) =>
      key === "names" || key === "titles" ? undefined : value,
    ),
  );
  assert.equal(JSON.stringify(before).includes("보고서"), false);
  assert.equal(matches({ origin: "local:reports", bundle: shipped }), true);
  assert.equal(matches({ origin: "local:reports", bundle: before }), true);
  const renamed = addon();
  renamed.manifest.names = { ko: "다른 이름" };
  assert.equal(matches({ origin: "local:reports", bundle: renamed }), false);
  assert.equal(matches({ origin: null, bundle: shipped }), false);
});

test("a draft card shows titles in the display language and notes changed per-language names", () => {
  const ko = textFor("ko");
  assert.deepEqual(draftRows(addon(), ko, "ko"), [
    { label: "화면", value: "보고서 목록" },
    { label: "헤더", value: "보고서 열기 (버튼)" },
  ]);
  assert.deepEqual(draftRows(addon(), textFor("en"), "en"), [
    { label: "Screen", value: "Reports" },
    { label: "Header", value: "Open reports (Button)" },
  ]);
  const renamed = addon();
  renamed.manifest.names = { ko: "주간 보고서" };
  assert.deepEqual(draftChanges(addon(), renamed, ko), ["언어별 이름 변경"]);
});

test("every add-on shipped with the app has a Korean name", () => {
  const root = new URL("../../addons/", import.meta.url);
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(folders.length >= 6);
  for (const folder of folders) {
    const manifest = JSON.parse(
      readFileSync(new URL(`${folder.name}/artifact.json`, root), "utf8"),
    ) as Bundle["manifest"];
    assert.ok(manifest.names?.ko, folder.name);
    assert.notEqual(manifest.names?.ko, manifest.name, folder.name);
  }
});

test("the desktop pet add-on is called by the Korean name the owner chose", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../../addons/desktop-pet/artifact.json", import.meta.url), "utf8"),
  ) as Bundle["manifest"];
  assert.equal(manifest.names?.ko, "데스크톱 펫");
});
