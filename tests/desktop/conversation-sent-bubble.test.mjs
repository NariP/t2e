import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationApp,
  dom,
  pause,
  problems,
  projectWith,
  release,
  runs,
  until,
} from "./conversation-helpers.mjs";

test("a sent message appears once: its placeholder leaves when the conversation holds the message or queues it, and a repeated text is not mistaken for the earlier one", async (t) => {
  let gate = null;
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        workspace_run: async (_args, forward) => {
          await gate;
          return forward();
        },
      },
    },
  );
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  const mine = (text) =>
    ui
      .all('.work-transcript article[aria-label="내 메시지"]')
      .filter((el) => el.textContent.trim() === text);
  const placeholders = () => ui.all("[data-submitted-message]");
  const settled = async (text, count) => {
    await until(
      () => mine(text).filter((el) => !el.hasAttribute("data-submitted-message")).length === count,
      `${text} stored ${count} time(s)`,
    );
    await until(() => placeholders().length === 0, `${text} placeholder cleared`, 5000);
    await pause(100);
    assert.equal(mine(text).length, count, `${text} shows ${count} time(s)`);
  };

  await ui.send("Start");
  await ui.shows("Local runner response");
  await settled("Start", 1);

  await ui.send("Second request");
  await until(async () => (await runs(app)).length === 2, "second run");
  await settled("Second request", 1);

  let open;
  gate = new Promise((resolve) => {
    open = resolve;
  });
  await ui.send("Start");
  await until(() => placeholders().length === 1, "repeated text waits as a placeholder");
  await pause(300);
  assert.equal(placeholders().length, 1, "the earlier Start does not clear the new placeholder");
  assert.equal(mine("Start").length, 2);
  gate = null;
  open();
  await until(async () => (await runs(app)).length === 3, "third run");
  await settled("Start", 2);

  await ui.send("Fixture long run: build");
  await ui.button("작업 중단");
  await settled("Fixture long run: build", 1);
  await ui.send("Queued note");
  await until(
    () => ui.all(".followup-message .followup-text").some((el) => el.textContent === "Queued note"),
    "queued note waits",
  );
  await until(() => placeholders().length === 0, "queued placeholder cleared", 5000);
  assert.equal(mine("Queued note").length, 0, "a waiting message is shown only in the queue");
  await release(app);
  await until(async () => (await runs(app)).some((row) => row.text === "Queued note"), "sent");
  await settled("Queued note", 1);
  assert.deepEqual(problems(app), []);
});
