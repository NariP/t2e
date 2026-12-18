import assert from "node:assert/strict";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { botApp, helpers, noErrors, options, screen, until } from "./bot-helpers.mjs";

test("each bot's floating spirit follows its work state and stops moving everywhere when motion is turned off, after reopening too", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("mood-site");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Moody" })).id;
  await h.tools({
    "일을 맡겨 줘": [
      {
        action: "bot_run",
        args: { projectId: site, prompt: "Synthetic chore", requestId: "chore" },
      },
    ],
    "실패할 일을 맡겨 줘": [
      {
        action: "bot_run",
        args: { projectId: site, prompt: "Fixture fails once", requestId: "broken" },
      },
    ],
  });
  const rail = () =>
    s.all(".rail-bot").find((el) => (el.getAttribute("aria-label") ?? "").startsWith("Moody · "));
  const mood = (label) =>
    until(
      () => rail()?.getAttribute("aria-label").startsWith(`Moody · ${label}`),
      `${label} spirit`,
    );
  const box = await s.openBot("Moody");
  await mood("대기");
  assert.ok(rail().querySelector("canvas.bot-avatar"));
  await s.say(box, "일을 맡겨 줘");
  await mood("작업 중");
  const [task] = await h.ask({ kind: "botTasks", id: bot, org: "personal", project: site });
  await app.backend.invoke("workspace_run", {
    request: { id: task.id, request: "chore", text: "Synthetic chore" },
    options,
  });
  await mood("방금 끝냄");
  await s.say(box, "실패할 일을 맡겨 줘");
  const broken = await until(
    async () =>
      (await h.ask({ kind: "botTasks", id: bot, org: "personal", project: site })).find(
        (x) => x.name === "Fixture fails once",
      ),
    "failing task",
  );
  await app.backend
    .invoke("workspace_run", {
      request: { id: broken.id, request: "broken", text: "Fixture fails once" },
      options,
    })
    .catch((error) => assert.match(error.message, /Synthetic runner failure/));
  await mood("실패");
  const frames = () => {
    const w = s.w();
    w.document.hasFocus = () => true;
    w.dispatchEvent(new w.Event("focus"));
    const original = w.requestAnimationFrame.bind(w);
    let count = 0;
    w.requestAnimationFrame = (fn) => {
      count++;
      return original(fn);
    };
    const pass = async (n) => {
      for (let i = 0; i < n; i++) await new Promise((resolve) => original(resolve));
    };
    return { count: () => count, pass };
  };
  const still = async () => {
    let requested = 0;
    for (let round = 0; round < 60; round++) {
      const watched = frames();
      await watched.pass(10);
      requested = watched.count();
      if (requested === 0) break;
    }
    return requested;
  };
  const moving = frames();
  await until(() => moving.count() > 0, "spirits move while motion is on");
  const u = ui(app.view);
  const panel = await u.openSettingsTab("일반");
  const trigger = await until(
    () =>
      [...panel.querySelectorAll('[role="combobox"]')].find((el) =>
        (el.getAttribute("aria-label") ?? "").startsWith("봇 움직임"),
      ),
    "motion select",
  );
  trigger.dispatchEvent(new (s.w().KeyboardEvent)("keydown", { bubbles: true, key: "Enter" }));
  const off = await until(
    () => s.all('[role="option"]').find((el) => el.textContent.trim() === "끄기"),
    "off option",
  );
  off.click();
  await until(() => trigger.textContent.includes("끄기"), "motion off chosen");
  assert.equal(await still(), 0, "spirits stand still with motion off");
  await app.restart();
  const again = await ui(app.view).openSettingsTab("일반");
  await until(
    () =>
      [...again.querySelectorAll('[role="combobox"]')].find(
        (el) =>
          (el.getAttribute("aria-label") ?? "").startsWith("봇 움직임") &&
          el.textContent.includes("끄기"),
      ),
    "motion off after reopening",
  );
  await s.openBot("Moody");
  await until(() => rail()?.querySelector("canvas.bot-avatar"), "spirit after reopening");
  assert.equal(await still(), 0, "motion stays off after reopening");
  assert.deepEqual(noErrors(app), []);
});
