import assert from "node:assert/strict";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  release,
  runs,
  steerAck,
  until,
} from "./conversation-helpers.mjs";

test("messages sent during a run wait in order and can be edited, sent first, held, retried and deleted before the conversation sends them", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture long run: build");
  await ui.button("작업 중단");
  const queued = (text) =>
    ui
      .all(".followup-message")
      .find((el) => el.querySelector(".followup-text")?.textContent === text);
  for (const text of ["Queued A", "Queued B", "Queued C", "Fixture fails once", "Queued D"]) {
    await ui.send(text);
    await until(() => queued(text), `${text} waiting`);
  }
  const [thread] = await until(async () => {
    const rows = await ask(app, { kind: "projects" });
    const list = await ask(app, {
      kind: "threads",
      space: rows[0].id,
      search: "",
      archived: false,
    });
    return list.length ? list : null;
  }, "conversation");
  const queue = () => ask(app, { kind: "followups", id: thread.id });
  assert.deepEqual(
    (await queue()).map((row) => [row.text, row.state]),
    ["Queued A", "Queued B", "Queued C", "Fixture fails once", "Queued D"].map((text) => [
      text,
      "ready",
    ]),
  );
  const inside = (text, label) =>
    until(
      () =>
        [...(queued(text)?.querySelectorAll("button") ?? [])].find(
          (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === label && !b.disabled,
        ),
      `${label} for ${text}`,
    );

  (await inside("Queued A", "대기 메시지 수정")).click();
  const box = await until(
    () => ui.all("textarea").find((el) => el.value === "Queued A"),
    "queued text in the composer",
  );
  ui.type(box, "Queued A edited");
  ui.key(box, "Enter");
  await until(async () => (await queue())[0]?.text === "Queued A edited", "edit saved");

  (await inside("Queued B", "대기 메시지 수정")).click();
  await until(async () => (await queue())[1]?.state === "held", "held while editing");
  await ui.shows("수정 중 · 보내지 않고 기다려요");

  (await inside("Queued C", "지금 반영")).click();
  await until(async () => (await queue())[0]?.state === "sending", "passed to the running agent");
  assert.equal((await queue())[0].text, "Queued C");
  await steerAck(app, "defer");
  await until(async () => (await queue())[0]?.state === "ready", "kept at the front");
  assert.equal((await queue())[0].text, "Queued C");
  (await inside("Queued D", "대기 메시지 삭제")).click();
  await until(async () => !(await queue()).some((row) => row.text === "Queued D"), "deleted");

  await release(app);
  await until(
    async () =>
      (await queue()).find((row) => row.text === "Fixture fails once")?.state === "failed",
    "the failing message is kept",
  );
  const sent = async () => (await runs(app)).map((row) => row.text);
  assert.deepEqual(await sent(), [
    "Fixture long run: build",
    "Queued C",
    "Queued A edited",
    "Fixture fails once",
  ]);
  assert.equal((await queue()).find((row) => row.text === "Queued B")?.state, "held");
  await ui.shows("전송 실패");
  (await inside("Fixture fails once", "다시 보내기")).click();
  await until(async () => (await sent()).length === 5, "retried message sent");
  assert.equal((await sent())[4], "Fixture fails once");

  await ui.click("취소");
  await until(async () => (await sent()).length === 6, "released message sent");
  assert.equal((await sent())[5], "Queued B");
  await until(async () => (await queue()).length === 0, "queue empty");
  const calls = await runs(app);
  assert.ok(calls.every((row) => row.thread === thread.id));
  assert.ok(!calls.some((row) => row.text === "Queued D"), "a deleted message is never sent");
  assert.deepEqual(problems(app), []);
});

test("inline retry and cancellation preserve queued order and discard a late failure for an acknowledged followup", async (t) => {
  const attempts = [];
  let failDrain = false;
  const route = Promise.withResolvers();
  t.after(() => route.resolve());
  let loading = false;
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        async workspace_query({ request }, forward) {
          const value = await forward();
          if (request.kind === "thread" && value.lastRun) {
            loading = true;
            await route.promise;
          }
          return value;
        },
        async workspace_mutate({ request }, forward) {
          if (request.kind === "queueSubmission") {
            attempts.push(request.text);
            if (
              request.text === "cancel" ||
              (request.text === "retry" && attempts.filter((text) => text === "retry").length === 1)
            )
              throw Error("Synthetic queue rejection");
            failDrain = request.text === "accepted";
          }
          return forward();
        },
        async workspace_drain(_, forward) {
          if (failDrain) {
            failDrain = false;
            await forward();
            throw Error("Synthetic lost drain response");
          }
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
  const running = "Fixture long run: queue recovery";
  await ui.send(running);
  await ui.button("작업 중단");
  const queued = () => ui.all(".followup-text").map((el) => el.textContent);
  const failures = () => ui.all("[data-failed-message]");
  const failed = (text) =>
    until(() => failures().find((el) => el.querySelector(".markdown")?.textContent === text), text);
  const enqueue = async (text) => {
    ui.type(await ui.composer(), text);
    await ui.click("다음 차례에 보내기");
  };
  await until(() => loading, "runner settings requested");
  await enqueue("first");
  assert.deepEqual(attempts, ["first"], "queue submission while runner settings load");
  route.resolve();
  await until(() => queued().includes("first"), "first queued");
  await enqueue("retry");
  const retry = await failed("retry");
  await enqueue("cancel");
  const cancel = await failed("cancel");
  const box = await ui.composer();
  ui.type(box, "unfinished draft");
  cancel.querySelector('[aria-label="전송 취소"]').click();
  await until(() => failures().length === 1, "only retry remains");
  const button = retry.querySelector('[aria-label="다시 보내기"]');
  button.click();
  button.click();
  await until(() => queued().includes("retry") && failures().length === 0, "retry queued");
  assert.equal(box.value, "unfinished draft");
  await enqueue("accepted");
  await until(() => queued().includes("accepted"), "confirmed queue entry");
  assert.equal(failures().length, 0, "a confirmed queue entry must not offer a second send");
  await ui.shows("메시지를 대기열에 저장했지만 실행 상태를 확인하지 못했어요.");
  assert.deepEqual(queued(), ["first", "retry", "accepted"]);
  assert.deepEqual(attempts, ["first", "retry", "cancel", "retry", "accepted"]);
  await release(app);
  await until(
    async () => (await runs(app)).length >= 4 && queued().length === 0,
    "all work drained",
  );
  assert.deepEqual(
    (await runs(app)).map((row) => row.text),
    [running, "first", "retry", "accepted"],
  );
  assert.equal(ui.all("[data-submitted-message], [data-failed-message]").length, 0);
  assert.deepEqual(problems(app), []);
});

test("Enter pressed while the last model is still being checked sends once the check ends", async (t) => {
  let release = () => {};
  let hold = false;
  let checking = 0;
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        workspace_query: async (args, forward) => {
          if (hold && args?.request?.kind === "thread") {
            checking++;
            await new Promise((resolve) => {
              release = resolve;
            });
            checking--;
          }
          return forward();
        },
      },
    },
  );
  const { id: project } = await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  hold = true;
  await ui.send("First request");
  const sent = async () => (await runs(app)).map((row) => row.text);
  await until(async () => (await sent()).length === 1, "first run");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  await until(
    async () => (await ask(app, { kind: "messages", id: thread.id })).length === 2,
    "first reply",
  );
  await until(() => checking > 0, "the last model check is still running");
  const box = await ui.send("Second request");
  assert.equal(box.value, "Second request");
  hold = false;
  release();
  await until(async () => (await sent()).length === 2, "second run");
  await until(() => box.value === "", "the waiting draft was sent");
  await until(
    async () => (await ask(app, { kind: "messages", id: thread.id })).length === 4,
    "second reply",
  );
  assert.deepEqual(await sent(), ["First request", "Second request"]);
});

test("a Today request that cannot be sent stays in the conversation to send again or drop", async (t) => {
  let rejections = 2;
  const app = await conversationApp(
    t,
    {},
    {
      commands: {
        async workspace_run(_, forward) {
          if (rejections-- > 0) throw Error("Synthetic run rejection");
          return forward();
        },
      },
    },
  );
  const ui = dom(app.view);
  const say = async (text) => {
    const box = await until(
      () => app.view.doc.querySelector(".today-composer textarea:enabled"),
      "Today composer",
    );
    ui.type(box, text);
    await ui.click("요청 보내기");
  };
  const failed = (text) =>
    ui
      .all(".today-conversation [data-failed-message]")
      .find((el) => el.querySelector(".markdown")?.textContent === text);
  await say("drop me");
  await until(() => failed("drop me"), "first failed request");
  await say("send me again");
  await until(() => failed("send me again"), "second failed request");
  failed("drop me").querySelector('[aria-label="전송 취소"]').click();
  await until(() => !failed("drop me"), "dropped request");
  failed("send me again").querySelector('[aria-label="다시 보내기"]').click();
  await ui.shows("Local runner response");
  assert.equal(ui.all("[data-failed-message]").length, 0);
  assert.deepEqual(
    (await runs(app)).map((run) => run.text),
    ["send me again"],
  );
});
