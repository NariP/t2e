import assert from "node:assert/strict";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  refreshed,
  release,
  runs,
  settledRender,
  until,
} from "./conversation-helpers.mjs";

test("a sent message appears once: its placeholder leaves when the conversation holds the message or queues it, and a repeated text is not mistaken for the earlier one", async (t) => {
  let gate = null;
  let asked = 0;
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        workspace_run: async (_args, forward) => {
          asked++;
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
    await settledRender(view);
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
  const before = asked;
  await ui.send("Start");
  await until(() => placeholders().length === 1, "repeated text waits as a placeholder");
  await until(() => asked > before, "the repeated request held before the runner");
  await settledRender(view);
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

test("a reply keeps its bubble from the first streamed word to the saved answer, and thumbnails wait for the end", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture long run: film");
  await ui.button("작업 중단");
  const [session] = (await ask(app, { kind: "rendererIndex" })).sessions;
  await until(
    () =>
      app.backend.calls.some(
        (call) => call.command === "reply_snapshot" && call.args.sessionId === session.id,
      ),
    "live reply subscription",
  );
  const started = Date.parse(session.updatedAt);
  const stream = (sequence, text, done = false) =>
    view.emit("t2e:renderer-reply", {
      sessionId: session.id,
      runId: session.runId,
      updatedAt: new Date(started + sequence * 1000).toISOString(),
      sequence,
      text,
      reset: false,
      done,
    });
  const answers = () => ui.all('.work-transcript article[aria-label$="답변"]');
  await until(
    () =>
      app.backend.calls.some(
        (call) => call.command === "reply_snapshot" && call.args.sessionId === session.id,
      ),
    "the conversation follows the live reply",
  );
  stream(1, "Writing the answer `out/cut.png` ");
  await until(() => answers().length === 1, "streamed reply");
  const [bubble] = answers();
  await until(() => bubble.textContent.includes("out/cut.png"), "streamed text");
  assert.equal(ui.all(".media-gallery").length, 0);
  stream(2, "", true);
  await settledRender(view);
  assert.ok(answers()[0] === bubble, "the draft stays when the stream ends");
  await refreshed(app, view);
  assert.ok(answers()[0] === bubble, "the draft stays until the saved answer arrives");
  await release(app);
  await until(() => bubble.textContent.includes("Long run finished"), "saved answer");
  assert.deepEqual(answers(), [bubble]);
});
