import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  folder,
  problems,
  until,
} from "./conversation-helpers.mjs";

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
  db.prepare("INSERT INTO imported_project_folders(project_id) VALUES(?)").run(project);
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
  const home = await folder(app, "garden-moved");
  return { app, view, ui: dom(view), home };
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

test("project_reconnect lists disconnected imported projects, requires approval card confirmation, keeps project disconnected on deny, and preserves ID and history on approve", async (t) => {
  const { app, view, ui, home } = await imported(t);

  assert.deepEqual(await ask(app, { kind: "projects" }), [], "project starts disconnected");
  const pendingBefore = await ask(app, { kind: "importedProjects", org: "personal" });
  assert.equal(pendingBefore.length, 1);
  const importedProjectId = pendingBefore[0].id;
  assert.ok(importedProjectId);
  assert.equal(pendingBefore[0].name, "Garden notes");

  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "이관 프로젝트 목록 보여줘": [{ action: "project_reconnect", args: {} }],
      "Garden notes 폴더 다시 연결해줘": [
        { action: "project_reconnect", args: {} },
        { action: "project_reconnect", args: { id: importedProjectId, path: home } },
      ],
    }),
  );

  const sendToday = async (text) => {
    const box = await until(
      () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]:not(:disabled)'),
      "Today composer",
    );
    ui.type(box, text);
    await ui.click("요청 보내기");
  };
  const approvalCard = () =>
    until(
      () =>
        ui
          .all(".today-conversation .approval-card")
          .find((el) => el.textContent.includes("이관 프로젝트 다시 연결 · Garden notes")),
      "project_reconnect approval card",
    );

  await sendToday("이관 프로젝트 목록 보여줘");
  await ui.shows("Local runner response");
  assert.deepEqual(
    await ask(app, { kind: "projects" }),
    [],
    "listing imported projects does not connect anything",
  );

  await sendToday("Garden notes 폴더 다시 연결해줘");
  const firstCard = await approvalCard();
  assert.match(firstCard.textContent, /수정/);
  assert.match(firstCard.textContent, /조직: personal/);
  assert.match(
    firstCard.textContent,
    new RegExp(`새 폴더: ${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  );
  assert.deepEqual(
    await ask(app, { kind: "projects" }),
    [],
    "proposing reconnect leaves project disconnected before approval",
  );

  await ui.click("거절");
  await until(() => !view.doc.querySelector(".approval-card"), "denied approval card closes");
  assert.deepEqual(
    await ask(app, { kind: "projects" }),
    [],
    "denying reconnect leaves project disconnected",
  );
  assert.equal(
    (await ask(app, { kind: "importedProjects", org: "personal" })).length,
    1,
    "denied project stays in pending imported list",
  );

  await sendToday("Garden notes 폴더 다시 연결해줘");
  await approvalCard();
  await ui.click("이번만 허용");
  await until(() => !view.doc.querySelector(".approval-card"), "approved card closes");

  const reconnected = await until(
    async () => (await ask(app, { kind: "projects" })).find((row) => row.path === home),
    "imported project reconnected",
  );
  assert.equal(reconnected.id, importedProjectId, "original imported project ID is preserved");
  assert.equal(reconnected.name, "Garden notes");
  assert.equal(reconnected.org, "personal");
  assert.deepEqual(await ask(app, { kind: "importedProjects", org: "personal" }), []);

  await ui.openProjects();
  await ui.shows("Garden notes");
  await ui.openSession("Seed plan");
  await ui.shows("Start with herbs");
  assert.deepEqual(
    ui.all("article.work-message .markdown p").map((el) => el.textContent),
    ["Plan the spring beds", "Start with herbs"],
  );
  assert.deepEqual(problems(app), []);
});
