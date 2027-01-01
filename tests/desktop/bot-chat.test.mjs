import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, noErrors, screen, until } from "./bot-helpers.mjs";

test("a bot opened from the Bots rail shows a message box and a sent message is stored as a request in that bot's conversation", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Synthetic Helper" })).id;
  const box = await s.openBot("Synthetic Helper");
  assert.ok(!s.text().includes("프로젝트 폴더를 연결하세요"));
  await s.say(box, "Summarize the synthetic notes");
  const stored = await until(async () => {
    const chats = (await h.index()).sessions.filter(
      (chat) => chat.spaceKind === "bot" && chat.projectId === bot,
    );
    for (const chat of chats) {
      const sent = (await h.feed(chat.id)).some(
        (m) => m.role === "user" && m.text === "Summarize the synthetic notes",
      );
      if (sent) return chat;
    }
    return null;
  }, "the message stored in the bot conversation");
  assert.ok(!s.text().includes("프로젝트 폴더를 연결하세요"));
  assert.deepEqual(
    (await h.index()).sessions.filter((chat) => chat.projectId === bot).map((chat) => chat.id),
    [stored.id],
  );
  assert.deepEqual(noErrors(app), []);
});
