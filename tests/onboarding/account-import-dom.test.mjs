import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, host } from "../desktop/fixture-host.mjs";

test("AC-27 preview and reconnect retain only the chosen organizations after migration and restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-accounts-import-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "profile");
  const backup = join(dir, "legacy");
  for (const location of [root, backup]) {
    await mkdir(location);
    await writeFile(join(location, "fixture-marker"), "synthetic");
  }
  const work = new DatabaseSync(join(backup, "workspace.sqlite"));
  work.exec("CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id))");
  work.close();
  await writeFile(
    join(backup, "app-preferences.json"),
    JSON.stringify({
      "my-agent.theme": "dark",
      "my-agent.effort.codex": "high",
      "soffy.run-records.days": "42",
      "private.fixture": "never-expose-this-value",
    }),
  );
  const vault = new DatabaseSync(join(backup, "vault.sqlite"));
  vault.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY,body TEXT)");
  const source = [
    ["hobby", "Personal reading", "books"],
    ["globex", "Globex tools", "issues"],
    ["acme", "Acme tools", "builds"],
    ["shared", "Video library", "youtube"],
  ];
  for (const [org, label, service] of source) {
    vault
      .prepare("INSERT INTO accounts VALUES(?,?)")
      .run(label, JSON.stringify({ org, label, service, kind: "api-key" }));
  }
  vault.close();
  const bridge = host(buildFixtureBinary("maintenance-fixture"), root);
  t.after(bridge.close);
  const app = await buildDesktop();
  const mount = () =>
    mountDesktop(app, {
      invoke: (cmd, args) =>
        cmd === "onboarding_connect" ? Promise.resolve() : bridge.invoke(cmd, args),
    });
  let ui = mount();
  t.after(() => ui.close());
  const directory = () => bridge.invoke("read_profile_section", { section: "organizations" });
  const has = (s) => ui.find(() => ui.doc.body.textContent.includes(s), s);
  const scopeBox = (label, within) =>
    [...within.querySelectorAll("label")]
      .find((el) => el.textContent.trim() === label)
      ?.querySelector("input");
  await ui.click("Codex");
  await ui.click("English");
  await ui.click("Import a backup");
  await has("Review the projects");
  await ui.click("Apply selected preferences");
  await has("Applied 3 preferences.");
  assert.equal(ui.doc.body.textContent.includes("never-expose-this-value"), false);
  const prefs = await bridge.invoke("read_profile_section", { section: "preferences" });
  assert.equal(prefs.theme, "dark");
  assert.equal(prefs.efforts.codex, "high");
  assert.equal(prefs.runHistoryDays, 42);
  const incoming = Object.fromEntries(
    [...ui.doc.querySelectorAll("label")]
      .filter(
        (el) =>
          ["hobby", "globex", "acme"].includes(el.firstChild.textContent.trim()) &&
          el.querySelector("select"),
      )
      .map((el) => [
        el.firstChild.textContent.trim(),
        el.querySelector("select").selectedOptions[0],
      ]),
  );
  assert.equal(incoming.hobby.textContent, "Personal");
  assert.equal(incoming.globex.textContent, "globex");
  assert.equal(incoming.acme.textContent, "acme");
  const accountFields = [...ui.doc.querySelectorAll("fieldset")].filter((f) =>
    f.querySelector("legend")?.textContent.startsWith("Video library"),
  );
  assert.equal(accountFields.length, 1);
  const shared = accountFields[0];
  const owner = shared.querySelector("select");
  owner.value = incoming.globex.value;
  owner.dispatchEvent(new ui.doc.defaultView.Event("change", { bubbles: true }));
  assert.equal(scopeBox("acme", shared).checked, true);
  scopeBox("acme", shared).click();
  await ui.click("Register organizations and account settings");
  await ui.click("Copy workspace data");
  await has("New items copied");
  let saved = await directory();
  const common = saved.accounts.find((a) => a.service === "youtube");
  assert.equal(saved.accounts.length, 4);
  assert.equal(common.owner, incoming.globex.value);
  assert.deepEqual(new Set(common.scope), new Set(["personal", incoming.globex.value]));
  assert.ok(saved.accounts.every((a) => a.needsReconnect));
  await ui.click("Organizations");
  await ui.field("Working organization", "");
  async function edit(label) {
    await ui.click(`Edit ${label}`);
  }
  for (const [, label] of source) {
    await edit(label);
    await ui.field("Replace secret", "synthetic-fixture-key");
    await ui.click("Save account");
    await ui.find(
      () => !ui.doc.querySelector('input[autocomplete="new-password"]'),
      "saved account",
    );
  }
  await ui.click("New organization");
  await ui.field("Organization name", "Later");
  await ui.click("Create organization");
  await ui.button("Edit Later");
  saved = await directory();
  const later = saved.organizations.find((o) => o.name === "Later").id;
  ui.close();
  ui = mount();
  await ui.click("Organizations");
  async function available(id, expectedServices) {
    await ui.field("Working organization", id);
    await ui.find(
      () =>
        [...ui.doc.querySelectorAll("label")].some(
          (l) =>
            l.firstChild?.textContent.trim() === "Working organization" && l.control?.value === id,
        ),
      "selected organization",
    );
    const visible = () =>
      [...ui.doc.querySelectorAll("label")]
        .filter((l) => l.querySelector("select") && l.textContent.includes("default key"))
        .map((l) => l.firstChild.textContent.trim())
        .sort();
    await ui.find(
      () => JSON.stringify(visible()) === JSON.stringify([...expectedServices].sort()),
      `eligible services ${expectedServices.join(",")}`,
    );
  }
  await available("personal", ["books", "youtube"]);
  await available(incoming.globex.value, ["issues", "youtube"]);
  await available(incoming.acme.value, ["builds"]);
  await available(later, []);
  await ui.field("Working organization", "");
  await edit("Video library");
  const allowed = [...ui.doc.querySelectorAll("fieldset")].find(
    (f) => f.querySelector("legend")?.textContent === "Allowed organizations",
  );
  scopeBox("Later", allowed).click();
  await ui.click("Save account");
  await ui.find(() => !ui.doc.querySelector('input[autocomplete="new-password"]'), "scope saved");
  await available(later, ["youtube"]);
  assert.equal((await directory()).accounts.filter((a) => a.service === "youtube").length, 1);
});
