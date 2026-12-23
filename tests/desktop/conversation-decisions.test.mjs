import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  act,
  answersHandled,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

test("a question and an approval raised by the runner show as cards in that conversation, and each answer goes back to the same request", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture multiple-choice question");
  const card = () => view.doc.querySelector(".work-transcript .approval-card");
  await until(() => card()?.textContent.includes("Which day?"), "question card");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  const pending = () => ask(app, { kind: "pendingDecisions", thread: thread.id });
  const [question] = await pending();
  assert.deepEqual([question.kind, question.choices], ["question", ["Thursday", "Friday"]]);
  const choice = [...card().querySelectorAll("button")].find((b) => b.textContent === "Friday");
  choice.click();
  await ui.click("답변 보내기");
  await until(async () => (await pending()).length === 0, "question answered");
  const resumed = await until(
    async () => (await runs(app)).find((row) => row.text === "Which day?\nFriday"),
    "answer returned to the conversation",
  );
  assert.equal(resumed.thread, thread.id);
  await until(() => !card(), "card closes after the answer");

  await ui.send("Fixture approval request");
  await until(() => card()?.textContent.includes("Proceed with the review?"), "approval card");
  await ui.click("거절");
  await until(async () => (await pending()).length === 0, "approval denied");
  assert.equal(await answersHandled(app, 2), 2, "the denial is answered once");
  const continued = async () =>
    (await runs(app))
      .map((row) => row.text)
      .filter((text) => text.startsWith("Proceed with the review?"));
  assert.deepEqual(await continued(), [], "a denied approval does not continue the run");
  await ui.send("Fixture approval request");
  await until(
    () => card()?.textContent.includes("Proceed with the review?"),
    "second approval card",
  );
  await ui.click("이번만 허용");
  const approved = await until(
    async () => (await runs(app)).find((row) => row.text === "Proceed with the review?\napprove"),
    "approval returned to the conversation",
  );
  assert.equal(approved.thread, thread.id);
  assert.deepEqual(
    await continued(),
    ["Proceed with the review?\napprove"],
    "only the allowed approval continued the run",
  );
  assert.deepEqual(problems(app), []);
});

test("an approval raised by a tool shows its action as the title with the details below, and a card left from a run that already ended says it expired when answered", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const thread = (await act(app, { kind: "newThread", space: project, title: "Cleanup topic" })).id;
  await act(app, { kind: "localExchange", id: thread, text: "Clean up", answer: "Checking" });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  const card = db.prepare(
    "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,'approval',?,'[\"approve\",\"deny\"]',?)",
  );
  const tool = "11111111-1111-4111-8111-111111111111";
  const live = "22222222-2222-4222-8222-222222222222";
  card.run(
    tool,
    thread,
    `fixture-tool:${tool}`,
    tool,
    "Delete build output\nrm -rf build\n3 folders",
    JSON.stringify({ runner: "codex", model: "", effort: null }),
  );
  card.run(live, thread, `live:${live}`, live, "Run command\nmake release", "{}");
  db.prepare("INSERT INTO live_decisions(decision_id,questions) VALUES(?,'[]')").run(live);
  db.close();
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Cleanup topic");
  const cards = () => ui.all(".approval-card");
  const named = (title) => cards().find((el) => el.querySelector("strong")?.textContent === title);
  await until(() => named("Delete build output") && named("Run command"), "both cards");
  assert.equal(
    named("Delete build output").querySelector("pre").textContent,
    "rm -rf build\n3 folders",
  );
  assert.equal(named("Run command").querySelector("pre").textContent, "make release");

  const press = (title, label) =>
    [...named(title).querySelectorAll("button")]
      .find((b) => b.textContent.trim() === label)
      .click();
  press("Run command", "이번만 허용");
  await ui.shows("실행이 이미 끝나서 이 요청에는 더 답할 수 없어요.");
  assert.ok(!ui.text().includes("run has ended"), "the raw host message is not shown");
  await until(() => !named("Run command"), "expired live card clears from screen");
  const afterExpire = await ask(app, { kind: "pendingDecisions", thread });
  assert.ok(
    !afterExpire.some((row) => row.id === live),
    "expired live decision clears from pending",
  );

  press("Delete build output", "거절");
  await until(() => !named("Delete build output"), "denied card closes");
  const pending = await ask(app, { kind: "pendingDecisions", thread });
  assert.ok(!pending.some((row) => row.id === tool));
});

test("a multi-question card shows each question header and options, requires all answers, and clears when expired on submit", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const thread = (await act(app, { kind: "newThread", space: project, title: "Multi Q topic" })).id;
  await act(app, { kind: "localExchange", id: thread, text: "Deploy prep", answer: "Need info" });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  const multi = "33333333-3333-4333-8333-333333333333";
  const questions = [
    {
      header: "Target",
      question: "Target environment?",
      options: [{ label: "Staging", description: "Test environment" }, { label: "Production" }],
    },
    {
      header: "Checks",
      question: "Run smoke suite?",
      options: ["Yes", "Skip"],
    },
  ];
  db.prepare(
    "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,'question',?,'[]','{}')",
  ).run(multi, thread, `live:${multi}`, multi, "Target environment?\nRun smoke suite?");
  db.prepare("INSERT INTO live_decisions(decision_id,questions) VALUES(?,?)").run(
    multi,
    JSON.stringify(questions),
  );
  db.close();
  const pendingRows = await ask(app, { kind: "pendingDecisions", thread });
  assert.equal(pendingRows[0].questions.length, 2);

  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Multi Q topic");
  const card = () => view.doc.querySelector(".approval-card");
  await until(
    () =>
      card()?.textContent.includes("Target environment?") &&
      card()?.textContent.includes("Run smoke suite?"),
    "multi-question card rendered",
  );
  assert.ok(card().textContent.includes("Target"));
  assert.ok(card().textContent.includes("Checks"));
  const sendButton = () =>
    [...card().querySelectorAll("button")].find((b) => b.textContent.trim() === "답변 보내기");
  assert.equal(sendButton().disabled, true);
  [...card().querySelectorAll("button")].find((b) => b.textContent.trim() === "Staging").click();
  await until(
    () => card().querySelector('input[aria-label="Target environment?"]')?.value === "Staging",
    "first question filled",
  );
  assert.equal(sendButton().disabled, true);
  [...card().querySelectorAll("button")].find((b) => b.textContent.trim() === "Yes").click();
  await until(() => !sendButton().disabled, "submit enabled after all answers");
  sendButton().click();
  await ui.shows("실행이 이미 끝나서 이 요청에는 더 답할 수 없어요.");
  await until(() => !card(), "expired multi-question card clears from screen");
  const after = await ask(app, { kind: "pendingDecisions", thread });
  assert.equal(after.length, 0);
});

test("a stored approval shows the real target and reason before revealing unescaped code", async (t) => {
  const app = await conversationApp(t);
  const { id: space } = await projectWith(app);
  const { id: thread } = await act(app, { kind: "newThread", space, title: "Approval example" });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  const presentation = {
    title: "웹페이지에서 스크립트 실행",
    reason: "페이지 내용을 변경할 수 있어요.",
    description: "Other site",
    targets: [{ label: "사이트", value: "actual.test" }],
    expanded: false,
    blocks: [{ kind: "code", label: "실행할 코드", body: "const x = 1;\nx + 2" }],
  };
  db.prepare(
    "INSERT INTO thread_decisions(id,thread_id,source,root,kind,prompt,choices,options) VALUES('structured',?,'source','turn','approval','Legacy','[]',?)",
  ).run(thread, JSON.stringify({ presentation }));
  db.close();
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Approval example");
  const card = await until(() => view.doc.querySelector(".approval-card"), "stored approval");
  assert.equal(card.querySelector("strong").textContent, presentation.title);
  assert.ok(card.textContent.includes("actual.test"));
  assert.ok(card.textContent.includes(presentation.reason));
  assert.ok(card.textContent.includes("하는 일"));
  const detail = card.querySelector("details");
  assert.equal(detail.open, false);
  assert.match(detail.querySelector("summary").textContent, /실행할 코드 2줄/);
  detail.querySelector("summary").click();
  assert.equal(detail.querySelector("pre").textContent, presentation.blocks[0].body);
});
