import assert from "node:assert/strict";
import test from "node:test";
import { ask, conversationApp, dom, projectWith, runs, until } from "./conversation-helpers.mjs";

test("Escape in the composer stops the run, keeps the draft and holds the queued message", async (t) => {
  const app = await conversationApp(t);
  const project = await projectWith(app);
  const ui = dom(await app.restart());
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture long run: escape");
  assert.equal((await ui.button("작업 중단")).title, "중단 (Esc)");
  await ui.send("Queued next");
  const queued = () => ui.all(".followup-text").some((el) => el.textContent === "Queued next");
  await until(queued, "the next message waits");

  const box = await ui.composer();
  ui.type(box, "draft stays");
  const w = box.ownerDocument.defaultView;
  const pressEscape = (init = {}) =>
    box.dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }),
    );
  assert.ok(pressEscape({ isComposing: true }), "Escape while composing Korean is left alone");
  assert.equal(pressEscape(), false, "Escape is handled as a stop");

  await ui.shows("다시 대기시키기");
  await until(
    () => !ui.all("button").some((b) => ui.label(b) === "작업 중단"),
    "the run is no longer active",
  );
  const [thread] = await ask(app, {
    kind: "threads",
    space: project.id,
    search: "",
    archived: false,
  });
  const waiting = await ask(app, { kind: "followups", id: thread.id });
  assert.deepEqual(
    waiting.map((row) => [row.text, row.state]),
    [["Queued next", "held"]],
    "the queued message is stored as held, so nothing sends it later",
  );
  assert.equal((await ui.composer()).value, "draft stays");
  assert.ok(queued(), "the held message is still listed");
  assert.ok(!(await runs(app)).some((run) => run.text === "Queued next"), "it was not sent");
});

test("stopping a new conversation before its messages are read hands the request back", async (t) => {
  const stops = [];
  const held = Promise.withResolvers();
  t.after(() => held.resolve());
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        stop_work: async (args) => void stops.push(args.sessionId),
        workspace_query: async (args, forward) => {
          if (args.request?.kind === "messageFeed") await held.promise;
          return forward();
        },
      },
    },
  );
  await projectWith(app);
  const ui = dom(await app.restart());
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture long run: early stop");
  await ui.button("작업 중단");
  const box = await ui.composer();
  assert.equal(box.value, "", "the request left the composer");
  assert.equal(ui.key(box, "Escape"), false, "Escape is handled as a stop");
  await until(() => box.value === "Fixture long run: early stop", "the request is back");
  assert.equal(stops.length, 1);
});

test("Escape in Today stops the run once, says it is stopping and hands the unanswered request back", async (t) => {
  const stops = [];
  const stopped = Promise.withResolvers();
  t.after(() => stopped.resolve());
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        stop_work: async (args) => {
          stops.push(args.sessionId);
          await stopped.promise;
        },
      },
    },
  );
  const ui = dom(app.view);
  const box = () => app.view.doc.querySelector(".today-composer textarea:enabled");
  const progress = () => app.view.doc.querySelector(".today-conversation .chat-progress");
  const request = "Fixture long run: today";
  ui.type(await until(box, "Today composer"), request);
  await ui.click("요청 보내기");
  await until(
    () => progress()?.textContent === "생각하는 중…",
    "the saved request waits for a reply",
  );
  assert.equal(ui.key(box(), "Escape"), false, "Escape is handled as a stop");
  await until(
    () => progress()?.textContent === "중단하는 중…",
    "the stop shown before the run ends",
  );
  await until(() => box()?.value === request, "the request is back in the composer");
  ui.key(box(), "Escape");
  const { sessions } = await ask(app, { kind: "rendererIndex" });
  const today = sessions.find((session) => session.spaceKind === "today");
  assert.deepEqual(stops, [today.id]);
});
