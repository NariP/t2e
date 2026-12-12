import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  acceptDirectory,
  initialAccountScope,
} from "../../desktop-ui/src/features/onboarding/mapping.ts";
import { emptyDirectory } from "../../desktop-ui/src/features/organizations/policy.ts";
import { openApp } from "./app.mjs";
import { legacyBackup } from "./legacy-backup.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
async function directory(app) {
  return app.backend.invoke("read_profile_section", { section: "organizations" });
}

test("migration_preview and migration_apply preserve reviewed account scopes, conversations and the ID report", async (t) => {
  const backup = await legacyBackup(t);
  const workspace = await readFile(join(backup, "workspace.sqlite"));
  const app = await openApp(t, {
    env: { T2E_FIXTURE_BACKUP: backup },
    language: "ko",
  });
  const preview = await app.backend.invoke("migration_preview");
  assert.deepEqual(preview.counts, { account: 4, message: 3, project: 3, session: 2 });
  assert.ok(preview.deferred.some((item) => item.startsWith("app-youtube-playlists-hobby.json")));
  assert.deepEqual([...preview.organizations].sort(), ["atlas", "hobby", "studio"]);
  const organizations = { hobby: "personal", atlas: "org-atlas", studio: "org-studio" };
  const proposals = ["atlas", "studio"].map((name) => ({ name, id: organizations[name] }));
  const reviewed = preview.accounts.map((item) => ({
    ...item,
    ...initialAccountScope(item, organizations),
  }));
  const shared = reviewed.filter((item) => item.sourceOrg === "shared");
  assert.equal(shared.length, 1);
  assert.equal(shared[0].label, "Shared video");
  assert.deepEqual(shared[0].scope.sort(), ["org-atlas", "org-studio", "personal"]);
  shared[0].scope = ["personal", "org-atlas"];
  const before = (await directory(app)) ?? emptyDirectory();
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: acceptDirectory(before, proposals, organizations, reviewed),
  });
  const added = await app.backend.invoke("migration_apply", {
    ticket: preview.ticket,
    organizations,
  });
  assert.deepEqual(added, { project: 3, session: 2, message: 3 });
  const report = await app.backend.invoke("migration_last_report");
  assert.deepEqual(report.counts, preview.counts);
  assert.deepEqual(report.added, added);
  assert.deepEqual(report.deferred, preview.deferred);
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
  assert.deepEqual(await readFile(join(backup, "workspace.sqlite")), workspace, "source unchanged");
});
