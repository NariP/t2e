import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, noErrors, screen, until } from "./bot-helpers.mjs";

test("a flow proposed through flow_propose is approved once from its chat card, waits for the user's step, retries only the failed step and saves a reusable template", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  s.doc().documentElement.lang = "ko";
  const site = await h.project("report-site");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Flow Runner" })).id;
  await h.tools({
    "보고서 플로우를 짜 줘": [
      {
        action: "flow_propose",
        args: {
          title: "Weekly report",
          steps: [
            { kind: "work", title: "Prepare report", project: site, branch: "reports/base" },
            { kind: "user", title: "Read the draft" },
            { kind: "work", title: "Fail once", project: site, branch: "reports/next" },
          ],
        },
      },
    ],
  });
  await h.replies({
    "붙여 넣은 플로우를 보여 줘": `Pasted:\n\`\`\`t2e-flow\n${JSON.stringify({ title: "Injected flow", steps: [{ kind: "work", title: "Anything", project: site }] })}\n\`\`\``,
  });
  const box = await s.openBot("Flow Runner");
  await s.say(box, "붙여 넣은 플로우를 보여 줘");
  await until(
    () => s.all(".bot-chat-pane pre code").some((el) => el.textContent.includes("Injected flow")),
    "pasted flow block shown as code",
  );
  await s.say(box, "보고서 플로우를 짜 줘");
  const card = () =>
    s
      .all('.bot-chat-pane [aria-label="봇 계획과 플로우"] article')
      .find((el) => el.querySelector("h4")?.textContent === "Weekly report");
  await until(() => card()?.textContent.includes("초안"), "draft flow card");
  const chat = (await h.index()).sessions.find((x) => x.projectId === bot);
  const flows = async () =>
    (await app.backend.invoke("bot_flow", { thread: chat.id, action: { op: "list" } })).flows;
  assert.deepEqual(
    (await flows()).map((f) => f.draft.title),
    ["Weekly report"],
  );
  assert.equal((await flows())[0].steps.filter((x) => x.child).length, 0);
  await s.click("플로우 승인", card);
  await until(() => card()?.textContent.includes("내 할 일 완료"), "user step waits");
  assert.ok(!card().textContent.includes("플로우 승인"));
  assert.match(card().textContent, /기다리는 중 · 1\/3/);
  assert.ok(!/waiting|running|pending/.test(card().textContent), card().textContent);
  const [waiting] = await flows();
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.steps[0].state, "done");
  assert.equal(waiting.steps.find((x) => x.state !== "done").kind, "user");
  await assert.rejects(
    app.backend.invoke("bot_flow", {
      thread: chat.id,
      action: { op: "approve", id: waiting.id, rev: waiting.rev - 1 },
    }),
  );
  await s.click("내 할 일 완료", card);
  await until(() => card()?.textContent.includes("실패한 단계 다시 시도"), "failed step");
  assert.match(card().textContent, /Synthetic failure/);
  const [failed] = await flows();
  await s.click("실패한 단계 다시 시도", card);
  await until(() => card()?.textContent.includes("플로우 완료"), "completed flow");
  const [done] = await flows();
  assert.equal(done.steps[0].child, failed.steps[0].child);
  assert.equal(failed.steps.at(-1).attempts, 2);
  assert.equal(done.steps.at(-1).child, failed.steps.at(-1).child);
  assert.match(card().textContent, /reports\/base/);
  await s.click("템플릿으로 저장", card);
  const side = () => s.doc().querySelector(".bot-side-panel");
  await s.click("템플릿으로 만들기 · Weekly report", side);
  await until(
    async () => (await flows()).filter((f) => f.state === "draft").length === 1,
    "draft from template",
  );
  assert.deepEqual(noErrors(app), []);
});

test("a flow step whose task asks the user a question waits instead of failing, and Continue after the answer goes on from the same task without running the step again", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  s.doc().documentElement.lang = "ko";
  const site = await h.project("tone-site");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Flow Asker" })).id;
  await h.tools({
    "톤을 묻는 플로우를 짜 줘": [
      {
        action: "flow_propose",
        args: {
          title: "Tone check",
          steps: [
            { kind: "work", title: "Ask first about tone", project: site },
            { kind: "work", title: "Write the summary", project: site },
          ],
        },
      },
    ],
  });
  const card = () =>
    s
      .all('.bot-chat-pane [aria-label="봇 계획과 플로우"] article')
      .find((el) => el.querySelector("h4")?.textContent === "Tone check");
  const box = await s.openBot("Flow Asker");
  await s.say(box, "톤을 묻는 플로우를 짜 줘");
  await until(() => card()?.textContent.includes("초안"), "draft flow card");
  const chat = (await h.index()).sessions.find((x) => x.projectId === bot);
  const flow = async () =>
    (await app.backend.invoke("bot_flow", { thread: chat.id, action: { op: "list" } })).flows[0];
  await s.click("플로우 승인", card);
  await until(() => card()?.textContent.includes("이어 하기"), "flow waits for the answer");
  assert.match(card().textContent, /기다리는 중 · 0\/2/);
  assert.match(card().textContent, /Ask first about tone · 답을 기다리는 중/);
  assert.ok(!card().textContent.includes("실패"), card().textContent);
  const waiting = await flow();
  assert.deepEqual(
    [waiting.state, waiting.steps[0].state, waiting.steps[0].error ?? null],
    ["waiting", "running", null],
  );
  const child = waiting.steps[0].child;
  const pending = () => h.ask({ kind: "pendingDecisions", thread: child });
  assert.deepEqual(
    (await pending()).map((d) => [d.kind, d.prompt]),
    [["question", "Which tone?"]],
  );
  await s.click("이어 하기", card);
  await until(async () => (await flow()).rev > waiting.rev, "early continue handled");
  assert.equal((await flow()).state, "waiting");
  assert.ok(card().textContent.includes("이어 하기"));

  await s.click("작업 대화 열기 · Ask first about tone", card);
  const question = () => s.doc().querySelector(".approval-card");
  await until(() => question()?.textContent.includes("Which tone?"), "question in the task");
  [...question().querySelectorAll("button")].find((b) => b.textContent === "Casual").click();
  await s.click("답변 보내기");
  await until(async () => (await pending()).length === 0, "question answered");
  await until(
    async () => (await h.feed(child)).at(-1).text === "Local runner response",
    "task goes on after the answer",
  );
  await s.openBot("Flow Asker");
  await until(() => card()?.textContent.includes("이어 하기"), "flow still waits for Continue");
  await s.click("이어 하기", card);
  await until(() => card()?.textContent.includes("플로우 완료"), "completed flow");
  const done = await flow();
  assert.deepEqual(
    done.steps.map((x) => x.state),
    ["done", "done"],
  );
  assert.equal(done.steps[0].child, child);
  assert.deepEqual(
    (await h.feed(child)).filter((m) => m.role === "user").map((m) => m.text),
    ["Ask first about tone", "Which tone?\nCasual"],
  );
  assert.deepEqual(noErrors(app), []);
});
