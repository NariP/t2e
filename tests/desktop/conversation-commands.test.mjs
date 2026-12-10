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

test("/rename, /compact and /resume rename the conversation, compact its history through the runner and reopen it to continue", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Draft the plan");
  await ui.shows("Local runner response");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  const panel = () => view.doc.getElementById("workbench-panel");

  await ui.send("/rename");
  const name = await until(
    () => panel()?.querySelector('input[aria-label="새 대화 이름"]'),
    "rename field",
  );
  await until(() => name.value === "Draft the plan", "current title");
  ui.type(name, "Release plan");
  [...panel().querySelectorAll(".tool-pane button")].find((b) => b.textContent === "저장").click();
  await until(
    async () => (await ask(app, { kind: "thread", id: thread.id })).title === "Release plan",
    "renamed",
  );
  await until(
    () => ui.all(".project-nav-session").some((el) => el.textContent.includes("Release plan")),
    "renamed in the list",
  );
  assert.equal((await runs(app)).length, 1, "renaming does not call the runner");

  await ui.send("/compact");
  await until(() => panel()?.textContent.includes("대화 압축"), "compact panel");
  const compact = await until(
    () =>
      [...panel().querySelectorAll(".tool-pane button")].find(
        (b) => b.textContent === "대화 압축" && !b.disabled,
      ),
    "compact button",
  );
  compact.click();
  const compacted = await until(
    async () => (await runs(app)).find((row) => row.text === "/compact"),
    "compaction run",
  );
  assert.equal(compacted.thread, thread.id);
  assert.match(compacted.prompt, /Summarize the prior summary/);
  assert.match(compacted.prompt, /Draft the plan/);
  assert.equal((await ask(app, { kind: "thread", id: thread.id })).permission, "risky");

  await ui.click("새 대화");
  await ui.send("/resume");
  const result = await until(
    () =>
      [...(panel()?.querySelectorAll(".resume-result") ?? [])].find((el) =>
        el.textContent.includes("Release plan"),
      ),
    "saved conversation in the picker",
  );
  result.click();
  await until(
    () => view.doc.querySelector(".desk-pane.focused")?.textContent.includes("Draft the plan"),
    "conversation reopened",
  );
  await ui.send("Continue with step two");
  const next = await until(
    async () => (await runs(app)).find((row) => row.text === "Continue with step two"),
    "continued run",
  );
  assert.equal(next.thread, thread.id, "the reopened conversation continues");
  assert.match(next.history, /Earlier conversation summary:\nLocal runner response/);
  assert.doesNotMatch(
    next.history,
    /Draft the plan/,
    "compacted messages are replaced by the summary",
  );
  assert.deepEqual(problems(app), []);
});
