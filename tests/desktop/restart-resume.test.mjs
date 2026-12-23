import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openConversation, seedConversation } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { waitFor } from "./dom-fixture.mjs";

const NOTE = "앱을 다시 켜서 하던 일을 이어서 진행해요.";
const feed = (app, id) =>
  app.backend
    .invoke("workspace_query", { request: { kind: "messageFeed", id } })
    .then((f) => f.messages.map((m) => m.text));
const seed = (app, title, folder) =>
  seedConversation(app, {
    title,
    text: "Render the report",
    answer: "Started",
    path: join(app.root, folder),
  });

test("reopening the app continues a run cut off by quitting, once, and leaves the rest alone", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const recent = await seed(app, "Long render", "recent");
  const old = await seed(app, "Old render", "old");
  const stopped = await seed(app, "Stopped render", "stopped");
  await app.backend.invoke("fixture_quit_mid_run", { thread: recent.id, minutesAgo: 1 });
  await app.backend.invoke("fixture_quit_mid_run", { thread: old.id, minutesAgo: 45 });
  await app.backend.invoke("fixture_quit_mid_run", {
    thread: stopped.id,
    minutesAgo: 1,
    stopped: true,
  });
  const view = await app.restart();
  await openConversation(view, "Long render");
  await view.find(
    () =>
      view.doc.body.textContent.includes(NOTE) &&
      view.doc.body.textContent.includes("Resumed work finished"),
    "the resumed note and the continued run's reply",
  );
  for (const other of [old, stopped]) {
    const texts = await feed(app, other.id);
    assert.ok(!texts.includes(NOTE));
    assert.ok(!texts.includes("Resumed work finished"));
  }
  await app.restart();
  const texts = await feed(app, recent.id);
  assert.equal(texts.filter((text) => text === NOTE).length, 1);
  assert.equal(texts.filter((text) => text === "Resumed work finished").length, 1);
});

test("a resumed run that cannot start says why", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const cut = await seed(app, "Broken render", "broken");
  await app.backend.invoke("fixture_quit_mid_run", {
    thread: cut.id,
    minutesAgo: 1,
    failResume: "runner missing",
  });
  await app.restart();
  const texts = await waitFor(
    async () => {
      const rows = await feed(app, cut.id);
      return rows.some((x) => x.startsWith("이어서 시작하지")) ? rows : null;
    },
    "the reason the resumed run could not start",
    { timeout: 5000, interval: 50 },
  );
  assert.ok(texts.includes("이어서 시작하지 못했어요: runner missing"));
});

test("an uncertain delivery offers one explicit continuation without replaying the original request", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const thread = await seed(app, "Interrupted report", "interrupted");
  await app.backend.invoke("fixture_quit_mid_run", { thread: thread.id, minutesAgo: 1 });
  const request = `quit-${thread.id}`;
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  try {
    const job = {
      id: request,
      scope: thread.id,
      kind: "run",
      payload: { runner: "codex" },
      fingerprint: "test",
      state: "uncertain",
      dependencies: [],
      revision: 2,
      nextAt: 0,
      leaseUntil: 0,
      result: { reason: "execution_interrupted" },
      notificationId: "test",
      notified: false,
    };
    db.prepare("INSERT INTO run_jobs(id,thread_id,record) VALUES(?,?,?)").run(
      request,
      thread.id,
      JSON.stringify(job),
    );
  } finally {
    db.close();
  }
  const view = await app.restart();
  await openConversation(view, "Interrupted report");
  await view.find(
    () => view.doc.body.textContent.includes("실행이 중단됐어요"),
    "interruption notice",
  );
  assert.equal(view.doc.body.textContent.match(/중단됐/gu).length, 1, "reported in one place");
  assert.ok(!view.doc.querySelector(".session-banner"), "no banner above the conversation");
  const before = await feed(app, thread.id);
  assert.ok(!before.includes(NOTE));
  assert.ok(!before.includes("Resumed work finished"));
  const button = view.doc.querySelector(".system-notice-body .chat-next button");
  assert.equal(button?.textContent, "이어서 진행");
  button.click();
  button.click();
  await view.find(
    () => view.doc.body.textContent.includes("Local runner response"),
    "continued work",
  );
  const after = await feed(app, thread.id);
  assert.equal(after.filter((text) => text.startsWith("중단된 작업")).length, 1);
  assert.equal(after.filter((text) => text === "Render the report").length, 1);
});
