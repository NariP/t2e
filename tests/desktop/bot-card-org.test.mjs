import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, screen, until } from "./bot-helpers.mjs";

test("a bot proposed from all of Today defaults to Personal on its card and is created in the organization chosen there", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  await s.click("오늘");
  await s.today("주간 정리를 맡길 사람이 필요해");
  const thread = await until(
    async () => (await h.index()).sessions.find((x) => x.spaceKind === "today"),
    "Today conversation",
  );
  const asked = await until(
    async () => (await h.feed(thread.id)).find((m) => m.role === "user"),
    "user message",
  );
  await h.tools({
    "정리 봇을 제안해 줘": [
      {
        action: "bot_propose",
        args: {
          key: "weekly",
          name: "Weekly Writer",
          responsibility: "Writes the weekly synthetic summary",
          reason: "The same request keeps coming back",
          messageIds: [asked.id],
        },
      },
    ],
  });
  await s.today("정리 봇을 제안해 줘");
  const card = () =>
    s.all(".bot-card").find((el) => el.querySelector("strong")?.textContent === "Weekly Writer");
  const owner = await until(
    () => card()?.querySelector('[role="combobox"][aria-label="소속"]'),
    "owner select on the card",
  );
  assert.equal(owner.textContent.trim(), "Personal");
  const w = app.view.doc.defaultView;
  owner.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const work = await until(
    () => s.all('[role="option"]').find((el) => el.textContent.trim() === "Work"),
    "Work option",
  );
  work.click();
  await until(() => owner.textContent.trim() === "Work", "Work chosen");
  await s.click("봇 만들기", card);
  const created = await until(
    async () =>
      (await h.index()).bots.find((b) => b.name === "Weekly Writer" && b.status !== "proposed"),
    "created bot",
  );
  assert.equal(created.org, "work");
});
