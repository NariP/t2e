import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./app.mjs";

test("a bot opened from the Bots rail shows a message box and a sent message is stored as a request in that bot's conversation", async (t) => {
  const ready = { installed: true, subscription: true };
  const app = await openApp(t, {
    language: "ko",
    commands: {
      engines_status: () => ({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
    },
  });
  const bot = (
    await app.backend.invoke("workspace_mutate", {
      request: { kind: "newBot", org: "personal", name: "Synthetic Helper" },
    })
  ).id;
  const view = app.view;
  await view.click("봇");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("button")].find(
        (el) => el.textContent.includes("Synthetic Helper") && !el.disabled,
      ),
    "bot in the navigator",
  );
  [...view.doc.querySelectorAll("button")]
    .find((el) => el.textContent.includes("Synthetic Helper"))
    .click();
  const box = await view.find(
    () => view.doc.querySelector(".bot-chat-pane textarea"),
    "bot chat composer",
  );
  assert.ok(!view.doc.body.textContent.includes("프로젝트 폴더를 연결하세요"));
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, "Summarize the synthetic notes");
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  const send = await view.find(
    () =>
      [...view.doc.querySelectorAll(".bot-chat-pane button")].find(
        (el) => /실행$/.test(el.getAttribute("aria-label") ?? "") && !el.disabled,
      ),
    "send button",
  );
  send.click();
  let stored;
  for (let i = 0; i < 200 && !stored; i++) {
    const index = await app.backend.invoke("workspace_query", {
      request: { kind: "rendererIndex" },
    });
    const chats = index.sessions.filter((s) => s.spaceKind === "bot" && s.projectId === bot);
    for (const chat of chats) {
      const feed = await app.backend.invoke("workspace_query", {
        request: { kind: "messageFeed", id: chat.id },
      });
      if (
        feed.messages.some((m) => m.role === "user" && m.text === "Summarize the synthetic notes")
      )
        stored = chat;
    }
    if (!stored) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(stored, "the message is stored in the bot conversation");
  assert.ok(!view.doc.body.textContent.includes("프로젝트 폴더를 연결하세요"));
  const index = await app.backend.invoke("workspace_query", { request: { kind: "rendererIndex" } });
  assert.deepEqual(
    index.sessions.filter((s) => s.projectId === bot).map((s) => s.id),
    [stored.id],
  );
  assert.deepEqual(
    app.errors.filter(([command]) => /^workspace_|^today_control$/.test(command)),
    [],
  );
});
