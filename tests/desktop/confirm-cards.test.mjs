import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";

const plan = (app, tools) =>
  writeFile(join(app.root, "fixture-runner-tools.json"), JSON.stringify(tools));
const cards = (view) => [...view.doc.querySelectorAll('[aria-label="작업 확인"]')];
const card = (view, index) =>
  until(
    () => {
      const found = cards(view)[index];
      return found?.querySelector('[aria-label="대상"]') ? found : null;
    },
    `confirm card ${index + 1}`,
  );
const button = (root, name) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const calls = (app, command) => app.backend.calls.filter((c) => c.command === command);

async function openProject(app) {
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  return { view, ui };
}

test("F01-09 session_manage archives and restores a project conversation only after explicit confirmation on the t2e-confirm card", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const target = await act(app, { kind: "newThread", space: project, title: "Old brainstorm" });
  const { view, ui } = await openProject(app);

  await ui.permission("전체 허용");
  await plan(app, {
    "Old brainstorm 대화 보관해줘": [
      { action: "session_manage", args: { action: "archive", ids: [target.id] } },
    ],
    "Old brainstorm 대화 복원해줘": [
      { action: "session_manage", args: { action: "restore", ids: [target.id] } },
    ],
  });

  await ui.send("Old brainstorm 대화 보관해줘");
  const first = await card(view, 0);
  assert.match(first.textContent, /대화 1개 보관/);
  assert.match(first.textContent, /보관함에서 다시 꺼낼 수 있어요/);
  assert.match(first.querySelector('[aria-label="대상"]').textContent, /Old brainstorm/);
  assert.equal(first.querySelector(".status-badge").textContent, "확인 대기");
  assert.equal(first.dataset.danger, undefined);
  assert.equal(view.doc.querySelector(".approval-card"), null);

  let active = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.ok(
    active.some((row) => row.id === target.id),
    "showing the archive card leaves the thread active",
  );

  const archiveBtn = button(first, "보관");
  archiveBtn.click();
  archiveBtn.click();
  await until(() => first.textContent.includes("대화 1개를 보관했어요."), "archived confirmation");
  assert.equal(first.querySelector(".status-badge").textContent, "완료");
  assert.equal(calls(app, "ticket_commit").length, 1, "double-click commits once");
  assert.equal(button(first, "보관"), undefined);
  assert.equal(button(first, "취소"), undefined);

  active = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.ok(!active.some((row) => row.id === target.id), "target leaves active list");
  const archived = await ask(app, { kind: "threads", space: project, search: "", archived: true });
  assert.ok(
    archived.some((row) => row.id === target.id),
    "target moves to archive",
  );

  const [mainThread] = active;
  const reopened = await openProject(app);
  await reopened.ui.openSession(mainThread.title);
  const again = await card(reopened.view, 0);
  await until(
    () => again.querySelector(".status-badge").textContent === "완료",
    "done after reopen",
  );
  assert.equal(button(again, "보관"), undefined);
  assert.equal(calls(app, "ticket_commit").length, 0, "reopening commits nothing");

  await reopened.ui.send("Old brainstorm 대화 복원해줘");
  const restoreCard = await card(reopened.view, 1);
  assert.match(restoreCard.textContent, /대화 1개 복원/);
  button(restoreCard, "복원").click();
  await until(
    () => restoreCard.textContent.includes("대화 1개를 복원했어요."),
    "restored confirmation",
  );
  assert.equal(restoreCard.querySelector(".status-badge").textContent, "완료");
  const restored = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.ok(
    restored.some((row) => row.id === target.id),
    "target is active again",
  );
  assert.deepEqual(problems(app), []);
});

test("F01-09 cancelling a danger delete ticket keeps the archived conversation and confirming delete removes it permanently", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const target = await act(app, { kind: "newThread", space: project, title: "Archived thread" });
  await act(app, { kind: "archiveThread", id: target.id, archived: true });

  await plan(app, {
    "Archived thread 완전히 지워줘": [
      { action: "session_manage", args: { action: "delete", ids: [target.id] } },
    ],
  });

  const { view, ui } = await openProject(app);
  await ui.send("Archived thread 완전히 지워줘");
  const first = await card(view, 0);
  assert.match(first.textContent, /대화 1개 삭제/);
  assert.equal(first.dataset.danger, "true");
  assert.match(
    first.querySelector('[aria-label="주의"]').textContent,
    /삭제한 대화와 첨부는 되돌릴 수 없어요/,
  );

  button(first, "취소").click();
  await until(() => first.textContent.includes("취소했어요."), "cancelled output");
  assert.equal(first.querySelector(".status-badge").textContent, "취소됨");
  assert.equal(button(first, "삭제"), undefined);
  assert.equal(calls(app, "ticket_cancel").length, 1);
  let archived = await ask(app, { kind: "threads", space: project, search: "", archived: true });
  assert.ok(
    archived.some((row) => row.id === target.id),
    "cancelling keeps the archived thread",
  );

  await ui.send("Archived thread 완전히 지워줘");
  const second = await card(view, 1);
  button(second, "삭제").click();
  await until(() => second.textContent.includes("대화 1개를 삭제했어요."), "deleted confirmation");
  assert.equal(second.querySelector(".status-badge").textContent, "완료");
  archived = await ask(app, { kind: "threads", space: project, search: "", archived: true });
  assert.ok(!archived.some((row) => row.id === target.id), "confirmed delete removes thread");
  assert.deepEqual(problems(app), []);
});

test("F01-09 expired, unconfirmed crash, changed target, unknown ticket and extra-field blocks render safely", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const target = await act(app, { kind: "newThread", space: project, title: "Target thread" });
  const main = await act(app, { kind: "newThread", space: project, title: "Control thread" });

  await plan(app, {
    "보관 카드 만들어줘": [
      { action: "session_manage", args: { action: "archive", ids: [target.id] } },
    ],
  });
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({
      "없는 티켓 보여줘": '```t2e-confirm\n{"ticket":"missing-ticket"}\n```',
      "이상한 티켓 보여줘": '```t2e-confirm\n{"ticket":"t-1","extra":1}\n```',
    }),
  );

  const { view, ui } = await openProject(app);
  await ui.openSession("Control thread");

  await ui.send("이상한 티켓 보여줘");
  await until(() => ui.text().includes('"extra":1'), "extra-field block stays plain code");
  assert.equal(cards(view).length, 0);
  assert.equal(calls(app, "ticket_review").length, 0);

  await ui.send("없는 티켓 보여줘");
  const missingCard = await until(() => cards(view)[0], "missing ticket card");
  const missingAlert = await until(
    () => missingCard.querySelector('[role="alert"]'),
    "missing ticket alert",
  );
  assert.match(missingAlert.textContent, /이 확인 카드를 찾지 못했어요\./);

  await ui.send("보관 카드 만들어줘");
  const changedCard = await card(view, 1);
  await act(app, { kind: "archiveThread", id: target.id, archived: true });
  button(changedCard, "보관").click();
  const changedAlert = await until(
    () => changedCard.querySelector('[role="alert"]'),
    "changed target alert",
  );
  assert.match(changedAlert.textContent, /대상 대화가 바뀌었어요/);

  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  const insert = db.prepare(
    "INSERT INTO tickets(ticket,thread,org,space,project,kind,payload,card,state,boot,expires,created) VALUES(?,?,?,?,?,'session.archive',?,?,?, ?, ?, unixepoch())",
  );
  const sampleCard = JSON.stringify({
    title: "대화 1개 보관",
    rows: [{ label: "대화", value: "Sample" }],
    confirmLabel: "보관",
    danger: false,
  });
  const expiredId = "expired-ticket-1";
  const crashedId = "crashed-ticket-1";
  insert.run(
    expiredId,
    main.id,
    "personal",
    project,
    1,
    '{"ids":["x"]}',
    sampleCard,
    "pending",
    null,
    1,
  );
  insert.run(
    crashedId,
    main.id,
    "personal",
    project,
    1,
    '{"ids":["x"]}',
    sampleCard,
    "running",
    "old-boot-id",
    2_000_000_000,
  );
  db.close();

  await act(app, {
    kind: "localExchange",
    id: main.id,
    text: "만료 및 중단 카드",
    answer: `\`\`\`t2e-confirm\n{"ticket":"${expiredId}"}\n\`\`\`\n\n\`\`\`t2e-confirm\n{"ticket":"${crashedId}"}\n\`\`\``,
  });

  const reopened = await openProject(app);
  await reopened.ui.openSession("Control thread");
  const expiredCard = await card(reopened.view, 2);
  await until(
    () => expiredCard.querySelector(".status-badge")?.textContent === "만료됨",
    "expired badge",
  );
  assert.match(expiredCard.textContent, /확인 기한이 지났어요/);
  assert.equal(button(expiredCard, "보관"), undefined);

  const crashedCard = await card(reopened.view, 3);
  await until(
    () => crashedCard.querySelector(".status-badge")?.textContent === "실패",
    "crashed failed badge",
  );
  const crashedAlert = await until(
    () => crashedCard.querySelector('[role="alert"]'),
    "crashed unconfirmed alert",
  );
  assert.match(crashedAlert.textContent, /확인되지 않은 실행/);
  assert.equal(button(crashedCard, "보관"), undefined);

  assert.deepEqual(
    problems(app).filter(([command]) => command !== "ticket_review" && command !== "ticket_commit"),
    [],
  );
});

test("AC-48 artifact_share renders a t2e-confirm card, cancelling keeps scope untouched, and confirming shares the same original artifact ID with the target org and project", async (t) => {
  const app = await conversationApp(t);
  const { id: mine } = await projectWith(app, "sample-app", "personal");
  const { id: marketing } = await projectWith(app, "marketing-app", "company");
  const created = await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: "personal", project: mine },
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "weekly-report",
          name: "Weekly report",
          version: "1.0.0",
          kind: "workflow",
          steps: ["Collect", "Summarize"],
        },
        files: {},
      },
    },
  });

  await plan(app, {
    "Weekly report를 Company 마케팅에 공유해줘": [
      {
        action: "artifact_share",
        args: { artifactId: created.id, targets: [{ org: "company", project: marketing }] },
      },
    ],
  });

  const { view, ui } = await openProject(app);

  const listIn = (context) =>
    app.backend.invoke("artifact_library", { request: { op: "list", context } });
  const getOriginal = () =>
    app.backend.invoke("artifact_library", {
      request: { op: "get", id: created.id, context: { organization: "personal", project: mine } },
    });

  await ui.send("Weekly report를 Company 마케팅에 공유해줘");
  const first = await card(view, 0);
  assert.match(first.textContent, /‘Weekly report’ 공유/);
  assert.match(
    first.textContent,
    /공유 대상은 같은 원본을 그대로 쓰고 고칠 수 있어요\. 복사본은 만들지 않아요\./,
  );
  const targetText = first.querySelector('[aria-label="대상"]').textContent;
  assert.match(targetText, /Weekly report/);
  assert.match(targetText, /워크플로/);
  assert.match(targetText, /Company · marketing-app/);
  assert.equal(first.querySelector(".status-badge").textContent, "확인 대기");
  assert.equal(first.dataset.danger, undefined);
  assert.equal(view.doc.querySelector(".approval-card"), null);

  assert.deepEqual(await listIn({ organization: "company", project: marketing }), []);
  assert.deepEqual((await getOriginal()).grants, []);

  button(first, "취소").click();
  await until(() => first.textContent.includes("취소했어요."), "share cancelled output");
  assert.equal(first.querySelector(".status-badge").textContent, "취소됨");
  assert.equal(button(first, "공유"), undefined);
  assert.equal(calls(app, "ticket_cancel").length, 1);
  assert.deepEqual(
    await listIn({ organization: "company", project: marketing }),
    [],
    "cancelling leaves target project without access",
  );
  assert.deepEqual((await getOriginal()).grants, [], "cancelling keeps original grants untouched");

  await ui.send("Weekly report를 Company 마케팅에 공유해줘");
  const second = await card(view, 1);
  const shareBtn = button(second, "공유");
  shareBtn.click();
  shareBtn.click();
  await until(
    () => second.textContent.includes("‘Weekly report’을(를) 1곳에 더 공유했어요."),
    "shared confirmation",
  );
  assert.equal(second.querySelector(".status-badge").textContent, "완료");
  assert.equal(calls(app, "ticket_commit").length, 1, "double-click commits share once");
  assert.equal(button(second, "공유"), undefined);
  assert.equal(button(second, "취소"), undefined);

  const sharedRows = await listIn({ organization: "company", project: marketing });
  assert.equal(sharedRows.length, 1);
  assert.equal(sharedRows[0].id, created.id, "target sees the same original artifact ID");
  assert.deepEqual(sharedRows[0].grants, [{ organization: "company", project: marketing }]);
  const ownerRows = await listIn({ organization: "personal", project: mine });
  assert.equal(ownerRows.length, 1, "no copy is created in owner project");
  assert.equal(ownerRows[0].id, created.id);

  const [thread] = await ask(app, { kind: "threads", space: mine, search: "", archived: false });
  const reopened = await openProject(app);
  await reopened.ui.openSession(thread.title);
  const againCancelled = await card(reopened.view, 0);
  const againDone = await card(reopened.view, 1);
  await until(
    () => againCancelled.querySelector(".status-badge").textContent === "취소됨",
    "cancelled state after reopen",
  );
  await until(
    () => againDone.querySelector(".status-badge").textContent === "완료",
    "done state after reopen",
  );
  assert.equal(calls(app, "ticket_commit").length, 0, "reopening commits nothing");
  assert.deepEqual(problems(app), []);
});
