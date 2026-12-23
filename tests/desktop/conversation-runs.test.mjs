import assert from "node:assert/strict";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  settledRender,
  until,
} from "./conversation-helpers.mjs";

test("a request goes out with the chosen runner, model and effort on Enter, Shift+Enter keeps writing, and each permission mode reaches the runner and stays with the conversation", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  let view = await app.restart();
  let ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.chooseRunner("Codex");
  (await ui.buttonStarting("모델 및 에포트:")).click();
  await ui.choose("모델 선택", "Codex Fixture");
  await ui.choose("에포트 선택", "xhigh");
  view.doc.dispatchEvent(new ui.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(
    () => !view.doc.querySelector('[aria-label="모델 및 에포트 설정"]'),
    "model settings closed",
  );
  await ui.permission("승인 요청");

  const box = await ui.composer();
  ui.type(box, "First line");
  assert.ok(ui.key(box, "Enter", { shiftKey: true }), "Shift+Enter is left to the text box");
  await settledRender(view);
  assert.equal((await runs(app)).length, 0, "Shift+Enter does not send");
  assert.equal(box.value, "First line");
  await ui.send("First line\nSecond line");
  await ui.shows("Local runner response");
  const [first] = await until(async () => {
    const rows = await runs(app);
    return rows.length ? rows : null;
  }, "runner call");
  assert.equal(first.text, "First line\nSecond line");
  assert.deepEqual(
    { runner: first.options.runner, model: first.options.model, effort: first.options.effort },
    { runner: "codex", model: "codex-fixture", effort: "xhigh" },
  );
  assert.equal(first.permission, "ask");
  assert.equal(box.value, "", "the composer clears after sending");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  const stored = await ask(app, { kind: "thread", id: thread.id });
  assert.equal(stored.permission, "ask");
  assert.deepEqual(
    [stored.lastRun.runner, stored.lastRun.model, stored.lastRun.effort],
    ["codex", "codex-fixture", "xhigh"],
  );
  assert.deepEqual(
    (await runs(app)).map((row) => row.text),
    ["First line\nSecond line"],
    "only the Enter request reached the runner",
  );

  for (const [label, mode, text] of [
    ["전체 허용", "allow", "Run the checks"],
    ["위험한 것만", "risky", "Clean the build folder"],
  ]) {
    await ui.permission(label);
    ui.type(await ui.composer(), text);
    await ui.click("이어서 실행");
    const call = await until(
      async () => (await runs(app)).find((row) => row.text === text),
      `${text} run`,
    );
    assert.equal(call.permission, mode, `${label} reaches the runner`);
    assert.equal(call.thread, thread.id, "the follow-up continues the same conversation");
    assert.equal((await ask(app, { kind: "thread", id: thread.id })).permission, mode);
  }

  view = await app.restart();
  ui = dom(view);
  await ui.openProjects();
  await ui.openSession("First line");
  await ui.buttonStarting("실행 권한: 위험한 것만");
  await until(
    () =>
      ui
        .all('button[aria-haspopup="dialog"]')
        .some((el) => el.getAttribute("aria-label") === "실행기 선택: Codex"),
    "runner kept",
  );
  await ui.buttonStarting("모델 및 에포트: Codex Fixture, Xhigh");
  assert.deepEqual(problems(app), []);
});
