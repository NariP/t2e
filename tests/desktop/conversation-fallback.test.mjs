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

test("when Claude hits its subscription limit the same request continues on Codex in the same conversation and the conversation says so", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await until(
    () =>
      ui
        .all('[role="combobox"]')
        .some((el) => el.getAttribute("aria-label") === "실행기 선택: Claude Code"),
    "Claude chosen",
  );
  await ui.send("Fixture exhausted subscription");
  await ui.shows("Continuing this conversation with Codex");
  await ui.shows("Alternate runner finished");
  const calls = await until(async () => {
    const rows = await runs(app);
    return rows.length === 2 ? rows : null;
  }, "both runners called");
  assert.deepEqual(
    calls.map((c) => [c.text, c.options.runner]),
    [
      ["Fixture exhausted subscription", "claude"],
      ["Fixture exhausted subscription", "codex"],
    ],
  );
  assert.equal(calls[0].thread, calls[1].thread, "the same conversation continues");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  assert.equal((await ask(app, { kind: "thread", id: thread.id })).lastRun.runner, "codex");
  await until(
    () =>
      ui
        .all('[role="combobox"]')
        .some((el) => el.getAttribute("aria-label") === "실행기 선택: Codex"),
    "the composer follows the runner that continued",
  );
  assert.deepEqual(problems(app), []);
});
