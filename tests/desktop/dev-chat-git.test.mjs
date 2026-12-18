import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  folder,
  ledger,
  problems,
  until,
} from "./conversation-helpers.mjs";
import { git, gitDirectory } from "./dev-tools-helpers.mjs";

const plan = (app, tools) =>
  writeFile(join(app.root, "fixture-runner-tools.json"), JSON.stringify(tools));

const button = (root, name) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === name);

const approval = (view, text) =>
  until(
    () =>
      [...view.doc.querySelectorAll(".approval-card")].find((el) => el.textContent.includes(text)),
    `${text} approval card`,
  );

const receipts = (view) =>
  [...view.doc.querySelectorAll(".work-transcript .decision-receipt button")].map((el) =>
    el.textContent.trim(),
  );

test("F13-02 chat git tool reads state and diff without approval and amends only after approving the reviewed plan, rendering t2e-git", async (t) => {
  const app = await conversationApp(t, { organizations: gitDirectory });
  const path = await folder(app, "sample-app", { "notes.txt": "first\n" });
  git(path, "init", "-q", "-b", "main");
  git(path, "add", "notes.txt");
  git(path, "commit", "-qm", "First");
  const { id: project } = await act(app, { kind: "connectProject", org: "personal", path });
  await writeFile(join(path, "notes.txt"), "first\nsecond\n");

  await plan(app, {
    "깃 상태와 변경 확인해줘": [
      { action: "git", args: { operation: "state" } },
      { action: "git", args: { operation: "diff" } },
    ],
    "마지막 커밋 메시지 고쳐줘": [
      { action: "git", args: { operation: "amend", message: "First, reworded" } },
    ],
  });

  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");

  await ui.send("깃 상태와 변경 확인해줘");
  await ui.shows("Local runner response");
  const readResults = await until(async () => {
    const rows = await ledger(app, "fixture-runner-tool-results.jsonl");
    return rows.length >= 2 ? rows : null;
  }, "read git tool results");
  const stateCall = readResults.find((r) => r.action === "git" && r.args?.operation === "state");
  const diffCall = readResults.find((r) => r.action === "git" && r.args?.operation === "diff");
  assert.equal(stateCall?.result?.branch, "main");
  assert.equal(stateCall?.result?.changed, 1);
  assert.match(diffCall?.result?.status ?? "", /notes\.txt/);
  assert.match(diffCall?.result?.diff ?? "", /\+second/);

  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.deepEqual(
    await ask(app, { kind: "pendingDecisions", thread: thread.id }),
    [],
    "read operations create no pending decisions",
  );
  assert.ok(!view.doc.querySelector(".approval-card"));

  await ui.send("마지막 커밋 메시지 고쳐줘");
  const firstCard = await approval(view, "Git · amend");
  assert.ok(
    firstCard.closest(".work-transcript .decision-slot"),
    "pending card sits in the conversation",
  );
  assert.equal(firstCard.querySelector("strong").textContent, "Git · amend");
  assert.equal(firstCard.querySelector(".status-badge").textContent, "수정");
  assert.match(firstCard.querySelector("pre").textContent, /"operation": "amend"/);
  assert.match(firstCard.querySelector("pre").textContent, /First, reworded/);
  assert.equal(git(path, "log", "-1", "--format=%s"), "First");

  button(firstCard, "거절").click();
  await until(() => !view.doc.querySelector(".approval-card"), "denied approval closes");
  await until(
    () => receipts(view).includes("✕ 거절됨 — Git · amend"),
    "denied card stays as a receipt",
  );
  assert.equal(
    git(path, "log", "-1", "--format=%s"),
    "First",
    "denying keeps commit message unchanged",
  );

  await ui.send("마지막 커밋 메시지 고쳐줘");
  const secondCard = await approval(view, "Git · amend");
  button(secondCard, "이번만 허용").click();
  await until(() => !view.doc.querySelector(".approval-card"), "approved card closes");
  await until(
    () => receipts(view).includes("✓ 실행됨 · 이번만 허용 — Git · amend"),
    "approved card stays as a receipt",
  );
  await until(
    () => git(path, "log", "-1", "--format=%s") === "First, reworded",
    "commit message amended",
  );

  const gitCard = await until(
    () => view.doc.querySelector(".git-card"),
    "t2e-git result card rendered in conversation",
  );
  assert.match(gitCard.textContent, /amend/);
  assert.match(gitCard.textContent, /done/);
  assert.match(gitCard.textContent, /마지막 commit을 고쳤어요/);

  const allResults = await ledger(app, "fixture-runner-tool-results.jsonl");
  const executedAmends = allResults.filter(
    (r) => r.action === "git" && r.args?.operation === "amend" && r.args?.confirmToken,
  );
  assert.equal(executedAmends.length, 1, "confirmToken executes once");
  assert.match(executedAmends[0].result?.show ?? "", /^```t2e-git\n/);
  assert.deepEqual(problems(app), []);
});
