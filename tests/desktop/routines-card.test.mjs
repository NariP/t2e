import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openConversation } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const org = "personal";
const organizations = {
  organizations: [{ id: org, name: "Personal", color: "#487b69" }],
  current: org,
  accounts: [],
  defaults: [],
};
const at = Math.floor(new Date("2031-03-04T09:00").getTime() / 1000);

async function routineChat(t) {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  const act = (request) => app.backend.invoke("workspace_mutate", { request });
  const path = join(app.root, "routine-project");
  await mkdir(path);
  const { id: project } = await act({ kind: "connectProject", org, path });
  const { id: thread } = await act({ kind: "newThread", space: project, title: "Routine check" });
  const [routine] = await app.backend.invoke("routines_control", {
    organization: org,
    action: {
      kind: "save",
      id: null,
      enabled: true,
      spec: {
        name: "Morning summary",
        project,
        prompt: "Summarize the synthetic notes",
        options: { runner: "codex", model: "", effort: null },
        thread,
        artifactRef: null,
        trigger: { kind: "clock", at, repeat: "weekdays" },
      },
    },
  });
  await act({
    kind: "localExchange",
    id: thread,
    text: "루틴 상태 보여 줘",
    answer: `예약 상태예요.\n\n\`\`\`t2e-routine\n${JSON.stringify({ id: routine.id })}\n\`\`\``,
  });
  const view = await app.restart();
  await openConversation(view, "Routine check");
  const card = await view.find(
    () =>
      view.doc.querySelector('section[aria-label="루틴"] dl') &&
      view.doc.querySelector('section[aria-label="루틴"]'),
    "routine card",
  );
  return { app, view, card, routine, project, thread };
}

const row = (card, name) =>
  [...card.querySelectorAll("dl > div")]
    .find((el) => el.querySelector("dt").textContent === name)
    ?.querySelector("dd")
    .textContent.trim();
const cardButton = (card, name) =>
  [...card.querySelectorAll("button")].find((el) => el.textContent.trim() === name && !el.disabled);
const routineCalls = (app) =>
  JSON.parse(
    JSON.stringify(
      app.backend.calls.filter(
        (c) => c.command === "routines_control" && c.args.action.kind !== "list",
      ),
    ),
  );

test("a routine card in a conversation shows the saved schedule and state and pauses and resumes the routine through the host after confirming", async (t) => {
  const { app, view, card, routine, thread } = await routineChat(t);
  assert.equal(card.querySelector("strong").textContent, "Morning summary");
  assert.match(card.querySelector("header").textContent, /예약 켜짐/);
  assert.equal(row(card, "실행할 대화"), `기존 대화 · ${thread}`);
  assert.match(row(card, "예약"), /^평일 · /);
  assert.equal(row(card, "최근 결과"), "아직 실행하지 않았어요");
  assert.ok(!card.textContent.includes("실행 위치"), "AI routine card has no location wording");
  assert.ok(!card.textContent.includes("클라우드 서버"));
  const before = routineCalls(app).length;
  cardButton(card, "예약 끄기").click();
  const confirm = await view.find(() => card.querySelector(".chat-routine-confirm"), "confirm");
  assert.match(confirm.textContent, /‘Morning summary’ 예약을 끌까요\?/);
  assert.equal(routineCalls(app).length, before, "nothing changes before confirming");
  [...confirm.querySelectorAll("button")].find((b) => b.textContent.trim() === "예약 끄기").click();
  await view.find(() => card.querySelector("header").textContent.includes("예약 꺼짐"), "paused");
  assert.deepEqual(routineCalls(app).slice(before), [
    {
      command: "routines_control",
      args: {
        organization: org,
        action: { kind: "compareToggle", id: routine.id, expected: true, enabled: false },
      },
    },
  ]);
  const [saved] = await app.backend.invoke("routines_control", {
    organization: org,
    action: { kind: "list" },
  });
  assert.equal(saved.enabled, false);

  const reopened = await app.restart();
  await openConversation(reopened, "Routine check");
  const again = await reopened.find(() => {
    const el = reopened.doc.querySelector('section[aria-label="루틴"]');
    return el?.querySelector("header").textContent.includes("예약 꺼짐") ? el : null;
  }, "paused after restart");
  cardButton(again, "예약 켜기").click();
  const resume = await reopened.find(() => again.querySelector(".chat-routine-confirm"), "confirm");
  assert.match(resume.textContent, /켤까요\? 다음 예약부터 실행돼요/);
  [...resume.querySelectorAll("button")].find((b) => b.textContent.trim() === "예약 켜기").click();
  await reopened.find(
    () => again.querySelector("header").textContent.includes("예약 켜짐"),
    "resumed",
  );
  assert.deepEqual(routineCalls(app).at(-1).args.action, {
    kind: "compareToggle",
    id: routine.id,
    expected: false,
    enabled: true,
  });
  assert.deepEqual(
    app.errors.filter(([command]) => command === "routines_control"),
    [],
  );
});

test("a routine card shows the latest run result after refresh and refuses a toggle whose state changed elsewhere", async (t) => {
  const { app, view, card, routine } = await routineChat(t);
  assert.equal(await app.backend.invoke("fixture_routine_tick", { at: at + 1 }), true);
  cardButton(card, "새로고침").click();
  await view.find(() => row(card, "최근 결과") !== "아직 실행하지 않았어요", "latest result");
  assert.match(row(card, "최근 결과"), /^완료/);
  await app.backend.invoke("routines_control", {
    organization: org,
    action: { kind: "toggle", id: routine.id, enabled: false },
  });
  cardButton(card, "예약 끄기").click();
  const confirm = await view.find(() => card.querySelector(".chat-routine-confirm"), "confirm");
  [...confirm.querySelectorAll("button")].find((b) => b.textContent.trim() === "예약 끄기").click();
  const alert = await view.find(() => card.querySelector('[role="alert"]'), "stale toggle error");
  assert.ok(alert.textContent.length > 0);
  assert.doesNotMatch(alert.textContent, /compare|expected|Error:/i);
  (await view.find(() => cardButton(card, "새로고침"), "refresh button")).click();
  await view.find(
    () => card.querySelector("header")?.textContent.includes("예약 꺼짐"),
    "fresh state",
  );
});
