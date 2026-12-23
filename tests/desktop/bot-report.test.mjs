import assert from "node:assert/strict";
import test from "node:test";
import {
  botApp,
  helpers,
  noErrors,
  options,
  organizations,
  screen,
  taskFinishedAt,
  until,
} from "./bot-helpers.mjs";

const clock = (at) => {
  const d = new Date(at * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

test("a bot's daily report is off by default and, once turned on in its settings, posts three lines to Today at the bot's own time once a day", async (t) => {
  const app = await botApp(t, {
    sections: { organizations: { ...organizations, current: "personal" } },
  });
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("report-site");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Reporter" })).id;
  await h.tools({
    "정리 일을 맡겨 줘": [
      {
        action: "bot_run",
        args: { projectId: site, prompt: "Tidy the synthetic notes", requestId: "tidy" },
      },
    ],
  });
  const box = await s.openBot("Reporter");
  await s.say(box, "정리 일을 맡겨 줘");
  const task = await until(
    async () => (await h.ask({ kind: "botTasks", id: bot, org: "personal", project: site }))[0],
    "assigned task",
  );
  await app.backend.invoke("workspace_run", {
    request: { id: task.id, request: "tidy", text: "Tidy the synthetic notes" },
    options,
  });
  const finished = taskFinishedAt(app, task.id);
  assert.equal(typeof finished, "number", "the task has a finish time");
  const due = Math.ceil((finished + 120) / 60) * 60;
  const reports = async () => (await h.index()).sessions.filter((x) => x.title === "봇 일일 보고");
  assert.equal(await app.backend.invoke("fixture_report_tick", { at: due + 3600 }), null);
  assert.deepEqual(await reports(), []);
  await s.click("봇 설정");
  const enable = await until(
    () =>
      s
        .all(".bot-settings label, .bot-settings button")
        .find((el) => el.textContent.includes("오늘에 하루 정리 올리기")),
    "daily report option",
  );
  const checkbox = enable.querySelector("input, button") ?? enable;
  const checked = () => checkbox.checked ?? checkbox.getAttribute("aria-checked") === "true";
  assert.equal(checked(), false);
  checkbox.click();
  await until(() => checked(), "daily report on");
  const time = await until(
    () => s.doc().querySelector('.bot-settings input[aria-label="보고 시각"]:not(:disabled)'),
    "report time",
  );
  s.type(time, clock(due));
  const duty = s
    .all(".bot-settings label")
    .find((el) => el.firstChild?.textContent.trim() === "담당 업무").control;
  s.type(duty, "Tidies the synthetic notes");
  await s.click("저장", () => s.doc().querySelector(".bot-settings"));
  await until(
    async () =>
      (await h.ask({ kind: "bots" })).find((b) => b.id === bot).dailyReport?.time === clock(due),
    "saved report time",
  );
  assert.equal(await app.backend.invoke("fixture_report_tick", { at: due - 30 }), due);
  assert.deepEqual(await reports(), []);
  await app.backend.invoke("fixture_report_tick", { at: due + 1 });
  await app.backend.invoke("fixture_report_tick", { at: due + 90 });
  const [thread] = await reports();
  const posted = (await h.feed(thread.id)).filter((m) => m.role === "assistant");
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].text.split("\n"), [
    "Reporter · 오늘 한 일 — Tidy the synthetic notes",
    "막힌 일 — 없음",
    "이어 할 일 — 없음",
  ]);
  await s.click("오늘");
  await s.shows("Reporter · 오늘 한 일 — Tidy the synthetic notes");
  assert.deepEqual(noErrors(app), []);
});
