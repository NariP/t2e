import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { act, conversationApp, dom, folder, problems, until } from "./conversation-helpers.mjs";

const directory = (app) => app.backend.invoke("read_profile_section", { section: "organizations" });
const calls = (app, name) => app.backend.calls.filter((c) => c.command === name);

async function imported(t) {
  const app = await conversationApp(t);
  const before = await folder(app, "Garden notes");
  const { id: project } = await act(app, { kind: "connectProject", org: "personal", path: before });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  const thread = "6a1f0c2e9b7d4e3a8c5b2f1e0d9c8b7a";
  db.prepare("INSERT INTO threads(id,space_id,title) VALUES(?,?,?)").run(
    thread,
    project,
    "Seed plan",
  );
  const message = db.prepare("INSERT INTO messages(thread_id,role,body) VALUES(?,?,?)");
  message.run(thread, "user", "Plan the spring beds");
  message.run(thread, "assistant", "Start with herbs");
  db.prepare("UPDATE spaces SET connected=0 WHERE id=?").run(project);
  db.close();
  await rm(before, { recursive: true, force: true });
  const current = await directory(app);
  await app.backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      ...current,
      accounts: [
        ...current.accounts,
        {
          id: "imported-home-github",
          label: "Home GitHub",
          service: "github",
          owner: "personal",
          archived: false,
          needsReconnect: true,
          kind: "api-key",
          scope: ["personal"],
        },
      ],
    },
  });
  const view = await app.restart();
  return { app, view, ui: dom(view) };
}

test("a key account kept from an earlier import is listed for its organization only as registered without a key, and entering the key again in the vault makes it usable", async (t) => {
  const { app, view, ui } = await imported(t);
  const before = (await directory(app)).accounts;
  assert.equal(before.length, 1);
  assert.equal(before[0].needsReconnect, true);
  assert.deepEqual([...before[0].scope], ["personal"]);
  assert.equal(calls(app, "store_key").length, 0, "no secret is kept from the import");

  ui.w.location.hash = "vault";
  await ui.choose("조직 태그", "Company");
  const tab = async () => {
    const trigger = await until(
      () => ui.all('[role="tab"]').find((el) => el.textContent.trim() === "API 키·비밀번호"),
      "keys tab",
    );
    trigger.dispatchEvent(new ui.w.MouseEvent("mousedown", { bubbles: true, button: 0 }));
    return until(() => {
      const body = view.doc.getElementById(trigger.getAttribute("aria-controls"));
      return body?.getAttribute("data-state") === "active" && body.firstElementChild ? body : null;
    }, "keys panel");
  };
  const elsewhere = await tab();
  await until(() => elsewhere.querySelector(".account-empty"), "empty list in Company");
  assert.ok(!elsewhere.textContent.includes("Home GitHub"));

  await ui.choose("조직 태그", "Personal");
  const panel = await tab();
  await ui.click("금고 시작");
  await until(() => panel.textContent.includes("암호화 저장 0개"), "vault started");
  await ui.click("Home GitHub 관리");
  const card = () =>
    ui
      .all(".vault-accounts article")
      .find((a) => a.querySelector("h3")?.textContent === "Home GitHub");
  await until(card, "account card");
  assert.equal(card().querySelector(".vault-status").textContent, "계정 등록됨");
  [...card().querySelectorAll("button")].find((b) => b.textContent.trim() === "계정 수정").click();
  await until(() => view.doc.querySelector('[role="dialog"].vault-edit-dialog'), "edit dialog");
  await view.field("API 키", "synthetic-home-secret");
  await ui.click("저장");
  await until(
    () => card()?.querySelector(".vault-status").textContent === "키 저장됨 · 연동 별도",
    "key stored",
  );
  const stored = calls(app, "store_key");
  assert.equal(stored.length, 1);
  const [after] = (await directory(app)).accounts;
  assert.equal(after.id, before[0].id, "the copied account is kept, not duplicated");
  assert.equal(after.needsReconnect, false);
  assert.equal(after.secretRef, stored[0].args.id);
  assert.deepEqual([...after.scope], ["personal"]);
  assert.ok(!view.doc.body.textContent.includes("synthetic-home-secret"));
  assert.deepEqual(problems(app), []);
});
