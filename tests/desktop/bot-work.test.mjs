import assert from "node:assert/strict";
import test from "node:test";
import {
  botApp,
  helpers,
  noErrors,
  options,
  screen,
  taskFinishedAt,
  until,
} from "./bot-helpers.mjs";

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
  const saved = await until(
    async () => (await h.ask({ kind: "bots" })).find((b) => b.id === bot)?.plans?.[0],
    "saved plan",
  );
  assert.deepEqual(
    saved.steps.map((step) => [step.title, step.after]),
    [
      ["Copy pass", []],
      ["Image pass", ["s1"]],
    ],
  );
  assert.ok(!s.doc().querySelector(".plan-card"));
  const plan = () =>
    [...s.doc().querySelectorAll(".bot-board .bot-tasklist-section")].find((el) =>
      el.textContent.includes("Site refresh"),
    );
  const run = (requestId, prompt, extra = {}) => ({
    action: "bot_run",
    args: {
      projectId: site,
      prompt,
      requestId,
      changes: [],
      ...extra,
    },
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
  assert.equal((await replies()).length, 3);
  assert.ok(await app.backend.invoke("fixture_bot_tick", { reply: "Copy summary", tools: [] }));
  app.view.emit("t2e:jobs");
  await until(async () => (await replies()).some((m) => m.text === "Copy summary"), "one summary");
  assert.equal((await replies()).length, 4);
  assert.ok(
    !(await h.feed(chat.id)).some(
      (m) => m.text.startsWith("[Bot report]") || m.text.startsWith("[봇 보고]"),
    ),
  );
  const details = await until(
    () => s.doc().querySelector(".bot-chat-pane details.task-result"),
    "task result",
  );
  assert.equal(details.open, false);
  details.querySelector("summary").click();
  assert.equal(details.open, true);
  assert.equal(
    details.querySelector("pre").textContent,
    (await h.feed(first.id)).find((m) => m.role === "assistant").text,
  );
  await until(
    () =>
      s
        .all(".bot-chat-pane .message, .bot-chat-pane article, .bot-chat-pane li")
        .some((el) => el.textContent.includes("Copy pass work")) &&
      s.doc().querySelector(".bot-chat-pane")?.textContent.includes("Local runner response"),
    "result report on screen",
  );
  await until(() => plan()?.textContent.includes("1/2 완료"), "plan progress after the step");
  assert.match(plan().closest(".bot-board").textContent, /Image pass/u);
  assert.match(plan().textContent, /Site refresh/u);
  const [updated] = (await h.ask({ kind: "bots" })).find((b) => b.id === bot).plans;
  assert.equal(updated.steps[0].sessionId, first.id);
  assert.equal(updated.steps[1].sessionId, null);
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
  const finished = taskFinishedAt(app, first.id);
  assert.equal(typeof finished, "number", "the first task has a finish time");
  assert.equal(await app.backend.invoke("fixture_archive_tick", { at: finished + 1700 }), 0);
  assert.equal(await app.backend.invoke("fixture_archive_tick", { at: finished + 1900 }), 1);
  assert.equal((await tasks()).find((x) => x.id === first.id).detail, "archived");
  app.view.emit("t2e:jobs");
  await until(
    () =>
      board()?.textContent.includes("Extra one") && !board().textContent.includes("Copy pass work"),
    "board refreshed before restart",
  );
  await app.restart();
  assert.equal(
    await app.backend.invoke("fixture_bot_tick", { reply: "No duplicate", tools: [] }),
    null,
  );
  assert.equal((await replies()).filter((m) => m.text === "Copy summary").length, 1);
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

test("the next action button continues the original project conversation", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const projectId = await h.project("drafts");
  const botId = (await h.act({ kind: "newBot", org: "personal", name: "Writer" })).id;
  const { sessionId: from } = await h.control("personal", { kind: "openChat", bot: botId });
  const { id: sessionId } = await h.act({
    kind: "delegate",
    from,
    project: projectId,
    text: "Draft",
    request: "original",
  });
  await app.backend.invoke("workspace_run", {
    request: { id: sessionId, request: "original", text: "Draft" },
    options,
  });
  const choice = {
    type: "bot_run",
    label: "초안 수정",
    botId,
    projectId,
    sessionId,
    prompt: "Revise draft",
  };
  await h.replies({ "후속 제안": ["```t2e-next", JSON.stringify([choice]), "```"].join("\n") });
  const box = await s.openBot("Writer");
  await s.say(box, "후속 제안");
  await s.click("초안 수정");
  const next = s.doc().querySelector(".chat-next");
  assert.equal(next.querySelector("button").getAttribute("aria-pressed"), "true");
  await s.click("보내기", () => next);
  await until(
    async () => (await h.feed(sessionId)).filter((m) => m.role === "assistant").length === 2,
    "revision reported",
  );
  assert.ok(await app.backend.invoke("fixture_bot_tick", { reply: "Updated draft", tools: [] }));
  assert.equal((await h.feed(from)).filter((m) => m.text === "Updated draft").length, 1);
  const tasks = await h.ask({ kind: "botTasks", id: botId, org: "personal", project: projectId });
  assert.deepEqual(
    tasks.map((task) => task.id),
    [sessionId],
  );
  assert.deepEqual(
    (await h.feed(sessionId)).filter((m) => m.role === "user").map((m) => m.text),
    ["Draft", "Revise draft"],
  );
  assert.deepEqual(noErrors(app), []);
});

test("F01-20 a selected assignment waits until a slot opens and starts just once", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const projectId = await h.project("desk");
  const botId = (await h.act({ kind: "newBot", org: "personal", name: "Writer" })).id;
  const { sessionId: from } = await h.control("personal", { kind: "openChat", bot: botId });
  for (const request of ["first", "second", "third"]) {
    await h.act({ kind: "delegate", from, project: projectId, text: request, request });
  }
  const choice = { type: "bot_run", label: "새 작업", prompt: "fourth", botId, projectId };
  await h.replies({
    "작업 제안": ["```t2e-next", JSON.stringify({ options: [choice] }), "```"].join("\n"),
  });
  await s.say(await s.openBot("Writer"), "작업 제안");
  await s.click("새 작업");
  await s.click("보내기", () => s.doc().querySelector(".chat-next"));
  await s.shows("봇 작업 대기 중");
  const tasks = () => h.ask({ kind: "botTasks", id: botId, org: "personal", project: projectId });
  assert.equal((await tasks()).length, 3);
  await h.act({ kind: "cancelAssignment", parent: from, request: "first" });
  await until(
    async () => (await tasks()).some((task) => task.name === "fourth" && task.detail === "done"),
    "deferred assignment",
  );
  assert.ok(await app.backend.invoke("fixture_bot_tick", { reply: "Fourth complete", tools: [] }));
  assert.equal((await h.feed(from)).filter((m) => m.text === "Fourth complete").length, 1);
  assert.equal((await tasks()).filter((task) => task.name === "fourth").length, 1);
  assert.ok(
    noErrors(app).every(
      ([command, message]) =>
        command === "workspace_mutate" &&
        message === "This bot already has three active assignments.",
    ),
  );
});
