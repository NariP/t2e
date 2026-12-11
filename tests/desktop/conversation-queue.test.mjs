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
