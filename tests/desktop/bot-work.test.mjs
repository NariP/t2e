import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, noErrors, options, screen, until } from "./bot-helpers.mjs";

test("a bot plans steps, hands at most three at once to a project, reports a finished task first in its chat, frees stopped slots and archives finished work after 30 minutes", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("site-copy");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Builder" })).id;
  await h.tools({
    "계획을 세워 줘": [
      {
        action: "bot_plan",
        args: {
          id: bot,
          title: "Site refresh",
          steps: [{ title: "Copy pass" }, { title: "Image pass", after: [1] }],
        },
      },
    ],
  });
  const box = await s.openBot("Builder");
  await s.say(box, "계획을 세워 줘");
  const plan = () => s.doc().querySelector('[aria-label="Site refresh 진척"]');
  await until(() => plan(), "plan card");
  await until(() => plan().textContent.includes("0/2 끝남"), "plan progress");
  assert.match(plan().textContent, /Copy pass.*시작 전 · 맡길 수 있음/);
  assert.match(plan().textContent, /Image pass.*앞 task 기다림/);
  const [saved] = (await h.ask({ kind: "bots" })).find((b) => b.id === bot).plans;
  const run = (requestId, prompt, extra = {}) => ({
    action: "bot_run",
    args: { projectId: site, prompt, requestId, ...extra },
  });
  await h.tools({
    "첫 단계를 맡겨 줘": [run("copy-pass", "Copy pass work", { planId: saved.id, stepId: "s1" })],
    "세 개 더 맡겨 줘": [
      run("extra-one", "Extra one"),
      run("extra-two", "Extra two"),
      run("extra-three", "Extra three"),
    ],
    "남은 하나를 다시 맡겨 줘": [run("extra-three", "Extra three")],
  });
  const tasks = () => h.ask({ kind: "botTasks", id: bot, org: "personal", project: site });
  const chat = (await h.index()).sessions.find((x) => x.projectId === bot);
  const replies = async () => (await h.feed(chat.id)).filter((m) => m.role !== "user");
  await s.say(box, "첫 단계를 맡겨 줘");
  await until(async () => (await tasks()).length === 1, "first task");
  await until(async () => (await replies()).length === 2, "reply after the first task");
  await s.say(box, "세 개 더 맡겨 줘");
  await until(async () => (await replies()).length === 3, "reply after more tasks");
  assert.deepEqual((await tasks()).map((x) => x.name).sort(), [
    "Copy pass work",
    "Extra one",
    "Extra two",
  ]);
  const board = () => s.doc().querySelector('[aria-label="Builder 작업 보드"]');
  await until(
    () =>
      ["Copy pass work", "Extra one", "Extra two"].every((x) => board()?.textContent.includes(x)),
    "three tasks on the board",
  );
  const first = (await tasks()).find((x) => x.name === "Copy pass work");
  await app.backend.invoke("workspace_run", {
    request: { id: first.id, request: "copy-pass", text: "Copy pass work" },
    options,
  });
  await until(
    async () => (await replies()).some((m) => m.text.startsWith("done\nCopy pass work")),
    "result report in the bot chat",
  );
  await until(
    () =>
      s
        .all(".bot-chat-pane .message, .bot-chat-pane article, .bot-chat-pane li")
        .some((el) => el.textContent.includes("Copy pass work")) &&
      s.doc().querySelector(".bot-chat-pane")?.textContent.includes("Local runner response"),
    "result report on screen",
  );
  await until(() => plan()?.textContent.includes("1/2 끝남"), "plan progress after the step");
  assert.match(plan().textContent, /Image pass.*시작 전 · 맡길 수 있음/);
  await s.say(box, "남은 하나를 다시 맡겨 줘");
  await until(async () => (await tasks()).length === 4, "freed slot used");
  const two = (await tasks()).find((x) => x.name === "Extra two");
  await h.tools({
    "두 번째 추가 일을 멈춰 줘": [{ action: "bot_stop", args: { sessionId: two.id } }],
    "하나 더 맡겨 줘": [run("extra-four", "Extra four")],
  });
  await s.say(box, "두 번째 추가 일을 멈춰 줘");
  await until(
    async () => (await tasks()).find((x) => x.id === two.id).detail === "cancelled",
    "stopped task",
  );
  await s.say(box, "하나 더 맡겨 줘");
  await until(async () => (await tasks()).length === 5, "slot freed by the stop");
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await app.backend.invoke("fixture_archive_tick", { at: now + 1700 }), 0);
  assert.equal(await app.backend.invoke("fixture_archive_tick", { at: now + 1900 }), 1);
  assert.equal((await tasks()).find((x) => x.id === first.id).detail, "archived");
  await app.restart();
  const again = await s.openBot("Builder");
  assert.ok(again);
  await until(
    () =>
      board()?.textContent.includes("Extra one") && !board().textContent.includes("Copy pass work"),
    "archived task leaves the board",
  );
  const index = await h.index();
  assert.equal(index.sessions.find((x) => x.id === first.id).archived, true);
  assert.deepEqual(noErrors(app), []);
});
