import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";
import { legacyBackup } from "./legacy-backup.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const pause = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const field = (root, name) =>
  [...root.querySelectorAll('[role="combobox"]')].find(
    (n) => n.getAttribute("aria-label") === name,
  );
const accountRow = (root, legend) =>
  [...root.querySelectorAll("fieldset")].find(
    (n) => n.querySelector("legend")?.textContent === legend,
  );
const checkbox = (row, org) =>
  [...row.querySelectorAll("label")]
    .find((n) => n.textContent.trim() === org)
    ?.querySelector('[role="checkbox"]');

async function directory(app) {
  return app.backend.invoke("read_profile_section", { section: "organizations" });
}

test("a backup preview maps hobby to Personal and each company to its own organization, keeps one editable shared account, and copies conversations with an ID report", async (t) => {
  const backup = await legacyBackup(t);
  const workspace = await readFile(join(backup, "workspace.sqlite"));
  const app = await openApp(t, {
    env: { T2E_FIXTURE_BACKUP: backup },
    sections: { onboarding: { runner: "codex", language: "ko", guideFinished: false, chrome: {} } },
  });
  const view = app.view;
  const guide = await view.find(() => view.doc.querySelector(".connection-guide"), "guide");
  await view.click("백업 가져오기");
  await view.find(() => guide.textContent.includes("이 백업에서 복사할"), "preview");
  const counts = Object.fromEntries(
    [...guide.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt").textContent,
      Number(row.querySelector("dd").textContent),
    ]),
  );
  assert.deepEqual(counts, { account: 4, message: 3, playlist: 1, project: 3, session: 2 });
  assert.equal(field(guide, "hobby").textContent, "Personal");
  assert.equal(field(guide, "atlas").textContent, "atlas");
  assert.equal(field(guide, "studio").textContent, "studio");
  assert.equal(field(guide, "shared"), undefined, "shared is not an organization");
  const legends = [...guide.querySelectorAll("fieldset legend")].map((n) => n.textContent);
  assert.equal(legends.filter((name) => name.startsWith("Shared video")).length, 1);
  const shared = accountRow(guide, "Shared video · youtube");
  for (const org of ["Personal", "atlas", "studio"])
    assert.equal(checkbox(shared, org).getAttribute("aria-checked"), "true", org);
  for (const [legend, org] of [
    ["Atlas Vercel · vercel", "atlas"],
    ["Studio GitHub · github", "studio"],
    ["Home GitHub · github", "Personal"],
  ]) {
    const row = accountRow(guide, legend);
    const checked = [...row.querySelectorAll('[role="checkbox"]')]
      .filter((n) => n.getAttribute("aria-checked") === "true")
      .map((n) => n.closest("label").textContent.trim());
    assert.deepEqual(checked, [org], legend);
  }
  checkbox(shared, "studio").click();
  await view.find(
    () => checkbox(shared, "studio").getAttribute("aria-checked") === "false",
    "scope edit",
  );
  await view.click("조직 및 계정 설정 등록");
  await view.click("작업 공간 복사");
  const result = await view.find(
    () =>
      [...guide.querySelectorAll("output")].find((n) => n.textContent.includes("새로 복사한 항목")),
    "copy result",
  );
  assert.match(result.textContent, /project 3/);
  assert.match(result.textContent, /session 2/);
  assert.match(result.textContent, /message 3/);
  const saved = await directory(app);
  const orgs = Object.fromEntries(saved.organizations.map((o) => [o.name, o.id]));
  assert.ok(orgs.Personal && orgs.atlas && orgs.studio);
  const accounts = Object.fromEntries(saved.accounts.map((a) => [a.label, a]));
  assert.equal(Object.keys(accounts).length, 4);
  assert.deepEqual(plain([accounts["Atlas Vercel"].owner, accounts["Atlas Vercel"].scope]), [
    orgs.atlas,
    [orgs.atlas],
  ]);
  assert.deepEqual(plain([accounts["Studio GitHub"].owner, accounts["Studio GitHub"].scope]), [
    orgs.studio,
    [orgs.studio],
  ]);
  assert.deepEqual(plain([accounts["Home GitHub"].owner, accounts["Home GitHub"].scope]), [
    orgs.Personal,
    [orgs.Personal],
  ]);
  assert.equal(accounts["Shared video"].owner, orgs.Personal);
  assert.deepEqual([...accounts["Shared video"].scope].sort(), [orgs.Personal, orgs.atlas].sort());
  for (const row of Object.values(accounts)) assert.equal(row.needsReconnect, true, row.label);
  const index = await app.backend.invoke("workspace_query", {
    request: { kind: "rendererIndex" },
    summary: true,
  });
  assert.equal(index.rows.projects.length, 0, "imported projects wait for their folder");
  const mapped = async (kind) =>
    Object.fromEntries(
      (await app.backend.invoke("migration_id_page", { kind })).rows.map((row) => [row[0], row[1]]),
    );
  const projects = await mapped("project");
  const sessions = await mapped("session");
  const messages = await mapped("message");
  assert.deepEqual(Object.keys(projects).sort(), ["p-atlas", "p-home", "p-studio"]);
  assert.deepEqual(Object.keys(sessions).sort(), ["s-atlas", "s-home"]);
  assert.deepEqual(Object.keys(messages).sort(), [
    "s-atlas/0000000000",
    "s-home/0000000000",
    "s-home/0000000001",
  ]);
  assert.equal(new Set(Object.values(messages)).size, 3);
  for (const [session, project, texts] of [
    ["s-home", "p-home", ["Plan the spring beds", "Start with herbs"]],
    ["s-atlas", "p-atlas", ["Draft the launch line"]],
  ]) {
    const thread = await app.backend.invoke("workspace_query", {
      request: { kind: "thread", id: sessions[session] },
    });
    assert.equal(thread.space, projects[project], session);
    const rows = await app.backend.invoke("workspace_query", {
      request: { kind: "messages", id: sessions[session] },
    });
    assert.deepEqual(plain(rows.map((row) => row.text)), texts);
  }
  await assert.rejects(
    app.backend.invoke("youtube_library", {
      organization: "personal",
      profile: null,
      request: { op: "list" },
    }),
  );
  await cp("addons/youtube-player", join(app.root, "fixture-package"), { recursive: true });
  const source = await app.backend.invoke("pick_artifact_folder");
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: source.origin,
      bundle: source.bundle,
      context: { organization: "personal", project: null },
    },
  });
  const library = await app.backend.invoke("youtube_library", {
    organization: "personal",
    profile: null,
    request: { op: "list" },
  });
  assert.deepEqual(plain(library.map((row) => [row.name, row.tracks.map((track) => track.id)])), [
    ["Focus mix", ["trackA1b2C3"]],
  ]);
  assert.deepEqual(await readFile(join(backup, "workspace.sqlite")), workspace, "source unchanged");
  await pause();
});
