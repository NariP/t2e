import assert from "node:assert/strict";
import test from "node:test";
import {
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
