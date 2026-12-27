import assert from "node:assert/strict";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  draftSaved,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

async function openProject(app, name = "sample-app") {
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click(name);
  return { view, ui };
}

test("project memory opened from the conversation is added, edited and deleted there, and the saved notes reach the next run", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  await act(app, {
    kind: "saveMemory",
    id: null,
    space: project,
    category: "decision",
    text: "Use the staging database",
  });
  const { view, ui } = await openProject(app);
  await ui.send("/memory");
  const panel = () => view.doc.getElementById("workbench-panel");
  await until(() => panel()?.textContent.includes("프로젝트 메모리"), "memory panel");
  await until(
    () => panel().textContent.includes("Use the staging database"),
    "saved decision shown",
  );
  await ui.click("메모리 추가");
  const field = (label) => until(() => panel().querySelector(`[aria-label="${label}"]`), label);
  ui.type(await field("메모리 제목"), "Release rule");
  ui.type(await field("메모리 내용"), "Ship on Thursdays");
  await ui.click("저장");
  const stored = () => ask(app, { kind: "memories", space: project });
  await until(
    async () => (await stored()).some((m) => m.text === "Release rule\nShip on Thursdays"),
    "memory saved",
  );
  const card = (title) =>
    [...panel().querySelectorAll("article")].find(
      (el) => el.querySelector("h3")?.textContent === title,
    );
  const listed = await until(
    () => card("Release rule")?.textContent.includes("Ship on Thursdays") && card("Release rule"),
    "new memory listed",
  );
  [...listed.querySelectorAll("button")].find((b) => b.textContent === "수정").click();
  ui.type(await field("메모리 내용"), "Ship on Fridays");
  await ui.click("저장");
  await until(
    async () => (await stored()).some((m) => m.text === "Release rule\nShip on Fridays"),
    "memory edited",
  );
  const rule = (await stored()).find((m) => m.text.startsWith("Release rule"));
  assert.equal(rule.category, "note");
  assert.equal((await stored()).length, 2, "editing keeps one memory");
  await until(() => panel().textContent.includes("Ship on Fridays"), "edited memory listed");

  const decision = await until(() => card("Use the staging database"), "decision card");
  [...decision.querySelectorAll("button")].find((b) => b.textContent === "삭제").click();
  await ui.click("삭제 확인");
  await until(async () => (await stored()).length === 1, "memory deleted");
  await until(
    () => !panel().textContent.includes("Use the staging database"),
    "deleted memory gone",
  );

  await ui.send("Check the release");
  const call = await until(
    async () => (await runs(app)).find((row) => row.text === "Check the release"),
    "run",
  );
  const memoryText = Array.isArray(call.memory)
    ? call.memory.map(([, text]) => text).join("\n")
    : String(call.memory ?? "");
  assert.match(memoryText, /Release rule[\s\n]+Ship on Fridays|Ship on Fridays/);
  assert.doesNotMatch(memoryText, /staging database/);
  assert.deepEqual(problems(app), []);
});

test("the composer shows the remaining context and cache hit rate the runner reported for this conversation", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const { view, ui } = await openProject(app);
  await ui.buttonStarting("컨텍스트 잔여량 미확인");
  await ui.send("Fixture context report");
  const indicator = await ui.buttonStarting("컨텍스트 75% 남음 · 캐시 적중 90%");
  assert.doesNotMatch(indicator.getAttribute("aria-label"), /X-Ray/);
  assert.match(indicator.getAttribute("aria-label"), /자세히 보기/);
  indicator.click();
  await ui.shows("컨텍스트 사용량");
  await ui.shows("50,000 / 200,000 토큰");
  await ui.shows("캐시 90%");
  assert.deepEqual(problems(app), []);
});

test("a reply is rated, given a note and copied, and the rating stays after reopening", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  let { view, ui } = await openProject(app);
  await ui.send("Write the summary");
  await ui.shows("Local runner response");
  const copied = [];
  Object.defineProperty(view.doc.defaultView.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text) => copied.push(text) },
  });
  await ui.click("답변 복사");
  await ui.button("복사됨");
  assert.deepEqual(copied, ["Local runner response"]);
  await ui.click("좋아요");
  await until(
    () => view.doc.querySelector('button[aria-label="좋아요"][aria-pressed="true"]'),
    "positive vote",
  );
  await ui.click("의견 남기기");
  ui.type(
    await until(() => view.doc.querySelector('input[aria-label="답변 수정 의견"]'), "note"),
    "Add the totals",
  );
  await ui.click("저장");
  await ui.shows("✍️ Add the totals");
  const [thread] = await until(async () => {
    const [p] = await ask(app, { kind: "projects" });
    const rows = await ask(app, { kind: "threads", space: p.id, search: "", archived: false });
    return rows.length ? rows : null;
  }, "conversation");
  const saved = await app.backend.invoke("message_feedback", { sessionId: thread.id });
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].keys, saved[0].note], [["good"], "Add the totals"]);
  view = await app.restart();
  ui = dom(view);
  await ui.openProjects();
  await ui.openSession("Write the summary");
  await until(
    () => view.doc.querySelector('button[aria-label="좋아요"][aria-pressed="true"]'),
    "positive vote",
  );
  await ui.shows("✍️ Add the totals");
  await ui.click("좋아요");
  await until(async () => {
    const rows = await app.backend.invoke("message_feedback", { sessionId: thread.id });
    return rows.length === 1 && rows[0].keys.length === 0;
  }, "rating removed");
  assert.deepEqual(problems(app), []);
});

test("switching to a negative rating on a rated reply asks what to fix, a rating changed in another window is refused in plain words and the saved one is shown, and rating never starts a run", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const { view, ui } = await openProject(app);
  await ui.send("Write the summary");
  await ui.shows("Local runner response");
  const feedback = (extra = {}) => {
    const sessionId = app.backend.calls.findLast((c) => c.command === "message_feedback").args
      .sessionId;
    return app.backend.invoke("message_feedback", { sessionId, ...extra });
  };
  await ui.click("좋아요");
  await until(
    () => view.doc.querySelector('button[aria-label="좋아요"][aria-pressed="true"]'),
    "positive vote",
  );
  assert.ok(!view.doc.querySelector('input[aria-label="답변 수정 의견"]'));
  await ui.click("별로예요");
  await until(
    () => view.doc.querySelector('button[aria-label="별로예요"][aria-pressed="true"]'),
    "negative vote",
  );
  ui.type(
    await until(() => view.doc.querySelector('input[aria-label="답변 수정 의견"]'), "note"),
    "Totals are off",
  );
  await ui.click("저장");
  await ui.shows("✍️ Totals are off");
  const [mine] = await feedback();
  assert.deepEqual([mine.keys, mine.note, mine.score], [["bad"], "Totals are off", -1]);

  await feedback({
    messageId: mine.messageId,
    value: { keys: ["useful"], note: "From the other window" },
    expected: mine,
  });
  await ui.click("좋아요");
  const alert = await until(
    () => view.doc.querySelector('.message-feedback [role="alert"]'),
    "conflict message",
  );
  assert.equal(alert.textContent, "다른 창에서 평가가 바뀌었어요. 다시 열어 주세요.");
  await until(
    () => view.doc.querySelector('button[aria-label="좋아요"][aria-pressed="true"]'),
    "positive vote",
  );
  await ui.shows("✍️ From the other window");
  assert.equal(
    (await ui.button("별로예요")).getAttribute("aria-pressed"),
    "false",
    "the stale rating is replaced by the saved one",
  );
  const [kept] = await feedback();
  assert.deepEqual([kept.keys, kept.note, kept.score], [["useful"], "From the other window", 1]);
  await ui.click("별로예요");
  await until(async () => {
    const [changed] = await feedback();
    return (
      changed.keys.length === 1 &&
      changed.keys[0] === "bad" &&
      changed.score === -1 &&
      changed.note === "From the other window"
    );
  }, "legacy vote replaced");
  assert.equal((await runs(app)).length, 1, "rating never starts a run");
  assert.deepEqual(
    problems(app).map(([command]) => command),
    ["message_feedback"],
    "only the refused save failed",
  );
});

test("text typed but not sent stays in each conversation when the user leaves the screen and comes back", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  const { view, ui } = await openProject(app);
  await ui.send("First request");
  await ui.shows("Local runner response");
  ui.type(await ui.composer(), "Unsent follow-up");
  await ui.click("새 대화");
  await until(async () => (await ui.composer()).value === "", "new conversation starts empty");
  ui.type(await ui.composer(), "Unsent new idea");
  await ui.click("오늘");
  await until(() => ui.w.location.hash === "#today", "Today screen");
  await draftSaved(view, "Unsent follow-up");
  await draftSaved(view, "Unsent new idea");
  await ui.openProjects();
  await ui.openSession("First request");
  await until(
    async () => (await ui.composer()).value === "Unsent follow-up",
    "follow-up draft kept",
  );
  await until(
    () =>
      ui
        .all('textarea[aria-label="프로젝트 작업 요청"]')
        .map((el) => el.value)
        .sort()
        .join("|") === "Unsent follow-up|Unsent new idea",
    "each pane keeps its own draft",
  );
  assert.equal((await runs(app)).length, 1, "drafts are never sent");
  assert.deepEqual(problems(app), []);
});
