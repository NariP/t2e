import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { botApp, helpers, noErrors, options, screen, until } from "./bot-helpers.mjs";

test("a handed task that cannot start frees its place at once, and stopping a task that is already running ends it as stopped, drops its waiting instruction and frees its place", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("site-copy");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Builder" })).id;
  const run = (requestId, prompt) => ({
    action: "bot_run",
    args: { projectId: site, prompt, requestId },
  });
  await h.tools({
    "시작 못 하는 일을 맡겨 줘": [run("dead-start", "Fixture cannot start the copy")],
    "세 개를 맡겨 줘": [
      run("long-one", "Fixture long run one"),
      run("long-two", "Fixture long run two"),
      run("long-three", "Fixture long run three"),
    ],
    "하나 더 맡겨 줘": [run("long-four", "Fixture long run four")],
  });
  const tasks = () => h.ask({ kind: "botTasks", id: bot, org: "personal", project: site });
  const task = async (name) => (await tasks()).find((x) => x.name === name);
  const board = () => s.doc().querySelector('[aria-label="Builder 작업 보드"]');
  const row = (name) =>
    [...(board()?.querySelectorAll("li") ?? [])].find(
      (li) => li.querySelector("strong")?.textContent === name,
    );
  const box = await s.openBot("Builder");
  await s.say(box, "시작 못 하는 일을 맡겨 줘");
  await until(
    async () => (await task("Fixture cannot start the copy"))?.detail === "failed",
    "task that never started is closed",
  );
  await until(
    () => row("Fixture cannot start the copy")?.textContent.includes("실패"),
    "failed task on the board",
  );
  const dead = await task("Fixture cannot start the copy");
  const reason = (await h.feed(dead.id)).filter((m) => m.role === "error");
  assert.equal(reason.length, 1);

  await s.say(box, "세 개를 맡겨 줘");
  await until(async () => (await tasks()).length === 4, "three tasks use the freed place");
  await until(
    () =>
      ["one", "two", "three"].every((n) =>
        row(`Fixture long run ${n}`)?.textContent.includes("진행 중"),
      ),
    "three running tasks on the board",
  );
  assert.match(s.doc().querySelector(".bot-board-running").textContent, /진행 중 3개/);
  const chat = (await h.index()).sessions.find((x) => x.projectId === bot);
  const replies = async () => (await h.feed(chat.id)).filter((m) => m.role !== "user");
  const before = (await replies()).length;
  await s.say(box, "하나 더 맡겨 줘");
  await until(async () => (await replies()).length === before + 1, "reply to the fourth request");
  assert.equal((await tasks()).length, 4);

  const two = await task("Fixture long run two");
  await h.act({ kind: "queueMessage", id: two.id, text: "Then add a footer", options });
  assert.equal((await h.ask({ kind: "followups", id: two.id })).length, 1);
  await h.tools({
    "두 번째 일을 멈춰 줘": [{ action: "bot_stop", args: { sessionId: two.id } }],
    "하나 더 맡겨 줘": [run("long-five", "Fixture long run five")],
  });
  await s.say(box, "두 번째 일을 멈춰 줘");
  await until(
    async () => (await task("Fixture long run two")).detail === "cancelled",
    "running task stopped",
  );
  await until(
    () => row("Fixture long run two")?.textContent.includes("중단"),
    "stopped task on the board",
  );
  assert.deepEqual(await h.ask({ kind: "followups", id: two.id }), []);
  await until(
    async () => (await h.feed(two.id)).some((m) => m.role === "error"),
    "stopped run ends",
  );
  assert.ok(row("Fixture long run one").textContent.includes("진행 중"));
  await s.say(box, "하나 더 맡겨 줘");
  await until(async () => (await tasks()).length === 5, "place freed by the stop");
  await until(
    () => row("Fixture long run five")?.textContent.includes("진행 중"),
    "new task running",
  );

  await writeFile(join(app.root, "fixture-release"), "1");
  await until(
    async () => (await task("Fixture long run one")).detail === "done",
    "released tasks finish",
  );
  await until(
    async () => (await tasks()).filter((task) => task.detail === "done").length === 3,
    "finished tasks report to the bot chat",
  );
  assert.ok(await app.backend.invoke("fixture_bot_tick", { reply: "Batch summary", tools: [] }));
  const batch = (await replies()).filter((m) => m.text === "Batch summary");
  assert.equal(batch.length, 1);
  assert.equal(batch[0].reports.filter((r) => r.title.startsWith("Fixture long run")).length, 3);
  assert.equal((await task("Fixture long run two")).detail, "cancelled");
  assert.ok(!(await replies()).some((m) => m.text.includes("Fixture long run two")));
  await until(
    () => row("Fixture long run two")?.textContent.includes("중단"),
    "stopped task stays stopped",
  );
  assert.deepEqual(noErrors(app), []);
});
