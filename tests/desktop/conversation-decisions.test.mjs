import assert from "node:assert/strict";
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
  const card = () => view.doc.querySelector(".approval-card");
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
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(
    !(await runs(app)).some((row) => row.text.startsWith("Proceed with the review?")),
    "a denied approval does not continue the run",
  );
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
  assert.deepEqual(problems(app), []);
});

test("an approval raised by a tool shows its action as the title with the details below, and a card left from a run that already ended says it expired when answered", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const thread = (await act(app, { kind: "newThread", space: project, title: "Cleanup topic" })).id;
  await act(app, { kind: "localExchange", id: thread, text: "Clean up", answer: "Checking" });
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  const card = db.prepare(
    "INSERT INTO thread_decisions(id,thread,source,root,kind,prompt,choices,options) VALUES(?,?,?,?,'approval',?,'[\"approve\",\"deny\"]',?)",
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
  db.prepare("INSERT INTO live_decisions(decision,thread,questions) VALUES(?,?,'[]')").run(
    live,
    thread,
  );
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

  press("Delete build output", "거절");
  await until(() => !named("Delete build output"), "denied card closes");
  const pending = await ask(app, { kind: "pendingDecisions", thread });
  assert.ok(!pending.some((row) => row.id === tool));
});
