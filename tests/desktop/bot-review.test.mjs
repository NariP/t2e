import assert from "node:assert/strict";
import test from "node:test";
import {
  botApp,
  helpers,
  noErrors,
  options,
  organizations,
  screen,
  until,
} from "./bot-helpers.mjs";

async function planner(t) {
  const app = await botApp(t, {
    sections: {
      organizations,
      onboarding: { runner: "codex", language: "ko", stage: "complete", chrome: {} },
    },
  });
  const h = helpers(app);
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Planner" })).id;
  return { app, h, bot };
}

for (const approve of [true, false]) {
  test(`bot_next waits for an explicit ${approve ? "approval" : "rejection"} in the bot conversation`, async (t) => {
    const { app, h, bot } = await planner(t);
    const control = (operation) => h.control("personal", { bot, ...operation });
    await control({ kind: "autonomy", enabled: true });
    const project = await h.project("sample");
    const { sessionId: from } = await control({ kind: "openChat" });
    const { id } = await h.act({
      kind: "delegate",
      from,
      project,
      text: "Gather notes",
      request: "notes",
    });
    await app.backend.invoke("workspace_run", {
      request: { id, request: "notes", text: "Gather notes" },
      options,
    });
    const tick = (reply, tools = []) => app.backend.invoke("fixture_bot_tick", { reply, tools });
    await tick("Ready", [
      {
        action: "bot_next",
        args: {
          phase: "build",
          text: "Publish notes",
          risk: "publish",
          recommendation: "Release approved notes",
        },
      },
    ]);
    const [gate] = (await control({ kind: "details" })).next;
    assert.ok(gate);
    await app.restart();
    const s = screen(app);
    await s.openBot("Planner");
    const panel = await until(
      () => s.doc().querySelector('.bot-chat-pane [aria-label="다음 작업 승인"]'),
      "pending recommendation in chat",
      5000,
    );
    assert.match(panel.textContent, /Release approved notes/);
    assert.match(panel.textContent, /Publish notes/);
    await s.click(approve ? "승인하고 진행" : "거절", () => panel);
    await until(async () => !(await control({ kind: "details" })).next.length, "gate resolved");
    await until(
      () => !s.doc().querySelector('[aria-label="다음 작업 승인"]'),
      "gate removed from the screen",
      5000,
    );
    const decisions = app.backend.calls.filter(
      (c) => c.args.action?.operation?.kind === "decideNext",
    );
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].args.action.operation.id, gate.id);
    assert.equal(decisions[0].args.action.operation.approve, approve);
    await tick("Finished");
    const work = await h.ask({ kind: "botTasks", id: bot, org: "personal", project });
    assert.equal(work.length, approve ? 2 : 1);
    assert.deepEqual(noErrors(app), []);
  });
}

test("the bot renders a decision card after two design checks and does not start a build", async (t) => {
  const { app, h, bot } = await planner(t);
  const project = await h.project("sample");
  const { sessionId: from } = await h.control("personal", { kind: "openChat", bot });
  const { id } = await h.act({
    kind: "delegate",
    from,
    project,
    text: "Plan a release",
    request: "plan",
  });
  await app.backend.invoke("workspace_run", {
    request: { id, request: "plan", text: "Plan a release" },
    options: { ...options, tier: "design" },
  });
  const tick = (reply) => app.backend.invoke("fixture_bot_tick", { reply, tools: [] });
  const fix =
    '```t2e-review\n{"verdict":"fix","summary":"Missing input","issues":["Check names"]}\n```';
  await tick(fix);
  await tick("Updated design");
  await tick(fix);
  assert.equal(await tick("Unexpected work"), null);
  await app.restart();
  const s = screen(app);
  await s.openBot("Planner");
  const card = await until(
    () =>
      s
        .all('.bot-chat-pane [aria-label="설계 점검 결과"]')
        .find((el) => el.textContent.includes("결정 필요")),
    "second review card",
    5000,
  );
  assert.match(card.textContent, /2차/);
  assert.match(card.textContent, /Check names/);
  assert.match(card.textContent, /여기서 멈추기/);
  assert.deepEqual(noErrors(app), []);
});

for (const proceed of [true, false]) {
  test(`missing review asks once before the user chooses to ${proceed ? "continue" : "stop"}`, async (t) => {
    const { app, h, bot } = await planner(t);
    const project = await h.project("sample");
    await h.control("personal", { kind: "autonomy", enabled: true, bot });
    const { sessionId: from } = await h.control("personal", { kind: "openChat", bot });
    const text = "Plan a release";
    const { id } = await h.act({ kind: "delegate", from, project, text, request: "plan" });
    await app.backend.invoke("workspace_run", {
      request: { id, request: "plan", text },
      options: { ...options, tier: "design" },
    });
    const tick = (reply) => app.backend.invoke("fixture_bot_tick", { reply, tools: [] });
    assert.ok(await tick(""));
    assert.ok(await tick("판단을 보류합니다."));
    assert.equal(await tick("Unexpected work"), null);
    await app.restart();
    const s = screen(app);
    await s.openBot("Planner");
    const cards = () => s.all('.bot-chat-pane [aria-label="설계 점검 결과"]');
    const card = await until(() => cards()[0], "missing review choice", 5000);
    assert.equal(cards().length, 1);
    assert.match(card.textContent, /Plan a release/);
    assert.match(card.textContent, /설계서.*완성/);
    assert.match(card.textContent, /확인하지 못/);
    assert.match(card.textContent, /점검 없이 진행/);
    assert.match(card.textContent, /여기서 멈추기/);
    const replies = async () =>
      (await h.feed(from)).filter((m) => m.role === "user" && m.text.includes(id));
    assert.equal((await replies()).length, 0);
    const choice = proceed ? "점검 없이 진행" : "여기서 멈추기";
    const button = [...card.querySelectorAll("button")].find(
      (el) => el.textContent.trim() === choice,
    );
    assert.ok(button.isConnected);
    assert.equal(button.disabled, false);
    button.click();
    button.click();
    await until(async () => (await replies()).length === 1, "explicit review reply", 5000);
    const [sent] = await replies();
    assert.deepEqual(JSON.parse(sent.text.split("\n")[1]), {
      design: id,
      decision: proceed ? "without_review" : "stop",
    });
    await until(
      () =>
        s
          .all(".bot-chat-pane .work-message.user")
          .some((el) => el.textContent.includes(proceed ? "점검 없이" : "맡기지 마")),
      "translated decision",
    );
    assert.equal(await tick("Unexpected automatic work"), null);
    assert.equal((await replies()).length, 1);
    assert.deepEqual(noErrors(app), []);
  });
}
