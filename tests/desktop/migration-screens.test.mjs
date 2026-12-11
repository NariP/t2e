import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ask, conversationApp, dom, nextFolder, problems, until } from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";
import { fullBackup } from "./legacy-backup.mjs";

const directory = (app) => app.backend.invoke("read_profile_section", { section: "organizations" });
const calls = (app, name) => app.backend.calls.filter((c) => c.command === name);

async function migrated(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "t2e-garden-")));
  cleanup(t, () => rm(home, { recursive: true, force: true }));
  const backup = await fullBackup(t, home);
  const source = await readFile(join(backup, "workspace.sqlite"));
  const app = await conversationApp(
    t,
    { onboarding: { runner: "codex", language: "ko", guideFinished: false, chrome: {} } },
    { env: { T2E_FIXTURE_BACKUP: backup } },
  );
  const first = app.view;
  const guide = await first.find(() => first.doc.querySelector(".connection-guide"), "guide");
  await first.click("백업 가져오기");
  await first.find(() => guide.textContent.includes("이 백업에서 복사할"), "preview");
  const counts = Object.fromEntries(
    [...guide.querySelectorAll("dl > div")].map((row) => [
      row.querySelector("dt").textContent,
      Number(row.querySelector("dd").textContent),
    ]),
  );
  assert.deepEqual(counts, {
    account: 1,
    attachmentReference: 1,
    bot: 1,
    journal: 1,
    message: 2,
    project: 1,
    routine: 1,
    session: 1,
  });
  assert.match(guide.textContent, /루틴은 모두 일시정지 상태로 복사합니다/);
  assert.match(guide.textContent, /메시지 1건의 첨부 파일도 함께 복사합니다/);
  assert.match(
    guide.textContent,
    /프로젝트 → 프로젝트 추가에서 가져온 프로젝트의 원래 폴더를 선택하세요/,
    "the guide names the screen path that reconnects a copied project",
  );
  await first.click("조직 및 계정 설정 등록");
  await first.click("작업 공간 복사");
  const result = await first.find(
    () =>
      [...guide.querySelectorAll("output")].find((n) => n.textContent.includes("새로 복사한 항목")),
    "copy result",
  );
  for (const kind of Object.keys(counts).filter((kind) => kind !== "account"))
    assert.match(result.textContent, new RegExp(`${kind} ${counts[kind]}`), kind);
  const state = await app.backend.invoke("read_profile_section", { section: "onboarding" });
  await app.backend.invoke("write_profile_section", {
    section: "onboarding",
    value: { ...state, guideFinished: true },
  });
  const view = await app.restart();
  assert.deepEqual(await readFile(join(backup, "workspace.sqlite")), source, "source unchanged");
  return { app, view, ui: dom(view), home };
}

test("after a backup is copied, adding the project's folder again opens its old conversation, and its bot, paused routine and finished todo are on their screens", async (t) => {
  const { app, view, ui, home } = await migrated(t);
  await ui.openProjects();
  assert.deepEqual(await ask(app, { kind: "projects" }), [], "the project waits for its folder");
  assert.ok(!ui.text().includes("Garden notes"));
  await nextFolder(app, home);
  await ui.click("프로젝트 추가");
  await ui.shows("프로젝트에 붙일 태그를 선택하세요.");
  await ui.click("폴더 선택");
  const project = await until(
    async () => (await ask(app, { kind: "projects" })).find((row) => row.path === home),
    "project connected",
  );
  assert.equal(project.name, "Garden notes");
  assert.equal(project.org, "personal");
  assert.equal((await ask(app, { kind: "projects" })).length, 1, "no second project is made");
  await ui.openSession("Seed plan");
  await ui.shows("Start with herbs");
  assert.deepEqual(
    ui.all("article.work-message .markdown p").map((el) => el.textContent),
    ["Plan the spring beds", "Start with herbs"],
  );
  assert.deepEqual(
    ui.all("article.work-message .sent-attachments").map((el) => el.textContent),
    ["beds.txt"],
  );

  ui.w.location.hash = "bots";
  await ui.shows("Garden Helper");
  await ui.shows("Plan the beds");

  ui.w.location.hash = "routines";
  await ui.shows("Watering report");
  await ui.shows("일시정지 · Garden notes");
  await ui.shows("기존 대화 · Seed plan");
  await ui.shows("List what to water");

  ui.w.location.hash = "journal";
  await until(() => view.doc.querySelector(".journal-page"), "journal page");
  const calendar = await until(() => {
    const trigger = view.doc.querySelector('button[aria-label^="일지 날짜:"]');
    if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
    return view.doc.querySelector(".ui-calendar");
  }, "calendar");
  for (let i = 0; i < 24 && !calendar.textContent.includes("2026년 1월"); i++) {
    calendar.querySelector('button[aria-label="이전 달"]').click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  [...calendar.querySelectorAll(".ui-calendar-grid button")]
    .find((b) => b.textContent === "15")
    .click();
  const entry = await until(
    () =>
      ui
        .all("article.journal-entry")
        .find((a) => a.querySelector("strong")?.textContent === "Order seeds"),
    "migrated todo",
  );
  assert.match(entry.textContent, /Basil and thyme/);
  assert.match(entry.textContent, /Garden notes/);
  assert.match(entry.textContent, /Receipt saved/);
  assert.equal(entry.closest(".journal-column").querySelector("h3").firstChild.textContent, "완료");
  assert.deepEqual(problems(app), []);
});

test("a key account copied from a backup is listed for its organization only as registered without a key, and entering the key again in the vault makes it usable", async (t) => {
  const { app, view, ui } = await migrated(t);
  const before = (await directory(app)).accounts;
  assert.equal(before.length, 1);
  assert.equal(before[0].needsReconnect, true);
  assert.deepEqual([...before[0].scope], ["personal"]);
  assert.equal(calls(app, "store_key").length, 0, "no secret is copied from the backup");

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
  const { app, view, ui, home } = await migrated(t);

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
          .all(".approval-card")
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
  assert.deepEqual(
    ui.all("article.work-message .sent-attachments").map((el) => el.textContent),
    ["beds.txt"],
  );
  assert.deepEqual(problems(app), []);
});
