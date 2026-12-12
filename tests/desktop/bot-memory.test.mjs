import assert from "node:assert/strict";
import test from "node:test";
import { botApp, helpers, noErrors, screen, until } from "./bot-helpers.mjs";

test("a bot edits its memory line by line through bot_remember up to 8,000 characters and the settings screen shows the result", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Memo Keeper" })).id;
  const remember = (patch) => [{ action: "bot_remember", args: { id: bot, ...patch } }];
  const long = "a".repeat(8000 - "Reply in three lines".length - 1);
  await h.tools({
    "이 규칙을 기억해 줘": remember({
      add: ["Use the synthetic glossary", "Reply in two lines"],
    }),
    "기억을 고쳐 줘": remember({
      remove: ["synthetic glossary"],
      replace: [{ from: "two lines", to: "Reply in three lines" }],
    }),
    "긴 기억을 더해 줘": remember({ add: [long] }),
    "한 줄 더 기억해 줘": remember({ add: ["One more line"] }),
  });
  const memory = async () => (await h.ask({ kind: "bots" })).find((b) => b.id === bot).memory;
  const box = await s.openBot("Memo Keeper");
  const step = async (text, expected) => {
    await s.say(box, text);
    await until(async () => (await memory()) === expected, `memory after "${text}"`);
  };
  await step("이 규칙을 기억해 줘", "Use the synthetic glossary\nReply in two lines");
  await step("기억을 고쳐 줘", "Reply in three lines");
  await step("긴 기억을 더해 줘", `Reply in three lines\n${long}`);
  assert.equal((await memory()).length, 8000);
  await s.say(box, "한 줄 더 기억해 줘");
  const chat = (await h.index()).sessions.find((x) => x.projectId === bot);
  await until(
    async () => (await h.feed(chat.id)).filter((m) => m.role === "assistant").length === 4,
    "fourth reply",
  );
  assert.equal(await memory(), `Reply in three lines\n${long}`);
  await s.click("봇 설정");
  const factsTab = await until(
    () =>
      s.all('.bot-settings [role="tab"]').find((el) => el.textContent.trim() === "Curated Facts"),
    "Curated Facts tab",
  );
  factsTab.dispatchEvent(
    new app.view.doc.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }),
  );
  factsTab.click();
  const field = await until(
    () =>
      s
        .all(".bot-settings textarea")
        .find((el) => el.getAttribute("aria-label") === "Curated Facts 기억"),
    "memory field",
  );
  assert.equal(field.value, `Reply in three lines\n${long}`);
  assert.equal(field.maxLength, 8000);
  assert.deepEqual(noErrors(app), []);
});

test("a definition change proposed through bot_suggest_change shows a card in the bot chat and changes the bot only when approved", async (t) => {
  const app = await botApp(t);
  const h = helpers(app);
  const s = screen(app);
  const site = await h.project("site-copy");
  const bot = (await h.act({ kind: "newBot", org: "personal", name: "Scope Bot" })).id;
  await h.tools({
    "범위를 사이트로 좁히자고 제안해 줘": [
      {
        action: "bot_suggest_change",
        args: { id: bot, field: "scope", value: [site], reason: "Only the site copy needs care" },
      },
    ],
    "실행기를 바꾸자고 제안해 줘": [
      {
        action: "bot_suggest_change",
        args: { id: bot, field: "provider", value: "gemini", reason: "Try another runner" },
      },
    ],
  });
  const definition = async () => (await h.control("personal", { kind: "details", bot })).definition;
  const box = await s.openBot("Scope Bot");
  await s.say(box, "범위를 사이트로 좁히자고 제안해 줘");
  const card = (reason) => s.all(".suggestion-card").find((el) => el.textContent.includes(reason));
  await until(() => card("Only the site copy needs care"), "scope change card");
  assert.match(card("Only the site copy needs care").textContent, /범위/);
  assert.match(card("Only the site copy needs care").textContent, new RegExp(site));
  assert.deepEqual((await definition()).projects, []);
  await s.click("이렇게 바꾸기", () => card("Only the site copy needs care"));
  await until(async () => (await definition()).projects.join() === site, "scope approved");
  await until(() => !card("Only the site copy needs care"), "scope card closed");
  await s.say(box, "실행기를 바꾸자고 제안해 줘");
  await until(() => card("Try another runner"), "runner change card");
  await s.click("숨기기", () => card("Try another runner"));
  await until(() => !card("Try another runner"), "runner card closed");
  const after = await definition();
  assert.equal(after.runner ?? null, null);
  assert.deepEqual(after.projects, [site]);
  assert.deepEqual(noErrors(app), []);
});
