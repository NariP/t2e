import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { act, conversationApp, dom, folder, until } from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a dev server the conversation started keeps running after the answer and a restart, shows its port only in that conversation, and stops and clears from the conversation", async (t) => {
  const listed = [];
  const app = await conversationApp(
    t,
    {},
    {
      language: "ko",
      commands: {
        dev_servers: async (args, forward) => {
          const reply = await forward();
          if (args.action === "list") listed.push({ thread: args.thread, servers: reply });
          return reply;
        },
      },
    },
  );
  const path = await folder(app, "sample-app");
  const { id: project } = await act(app, { kind: "connectProject", org: "personal", path });
  const { id: thread } = await act(app, {
    kind: "newThread",
    space: project,
    title: "Preview site",
  });
  const { id: other } = await act(app, { kind: "newThread", space: project, title: "Other work" });
  await act(app, {
    kind: "localExchange",
    id: thread,
    text: "Start a preview",
    answer: "The preview server is running.",
  });
  const request = {
    action: "start",
    root: join(app.root, "dev-servers"),
    sessionId: thread,
    cwd: path,
    command: "python3 -m http.server 0 --bind 127.0.0.1",
    language: "ko",
  };
  const started = JSON.parse(
    execFileSync(
      process.execPath,
      [
        resolve(".out/agent-bridge/dev-servers.mjs"),
        Buffer.from(JSON.stringify(request)).toString("base64"),
      ],
      { encoding: "utf8" },
    ),
  );
  cleanup(t, () => {
    if (alive(started.pid)) process.kill(-started.pid, "SIGKILL");
  });
  assert.equal(started.status, "running");
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.openSession("Other work");
  const elsewhere = await until(
    () => listed.find((row) => row.thread === other),
    "servers read for the other conversation",
  );
  assert.deepEqual(elsewhere.servers, []);
  assert.ok(!view.doc.querySelector(".session-servers"));
  await ui.openSession("Preview site");
  await ui.shows("개발 서버 1개 실행 중");
  await ui.shows("HTTP 미리보기");
  const port = await until(() => {
    const link = ui
      .all(".session-server a, .session-server button, .session-server small")
      .map((el) => el.textContent.match(/localhost:(\d+)/)?.[1])
      .find(Boolean);
    return link;
  }, "listening port");
  assert.ok(Number(port) > 0);
  await ui.click("HTTP 미리보기 종료");
  await ui.shows("개발 서버 종료됨");
  await until(() => !alive(started.pid), "server process ended");
  await ui.click("HTTP 미리보기 목록에서 정리");
  await until(() => !view.doc.querySelector(".session-servers"), "cleared");
  assert.deepEqual(
    (await readdir(join(app.root, "dev-servers"))).filter((f) => f.endsWith(".json")),
    [],
  );
  const calls = JSON.parse(
    JSON.stringify(app.backend.calls.filter((c) => c.command === "dev_servers").map((c) => c.args)),
  );
  assert.deepEqual(
    calls.find((c) => c.action === "stop"),
    { thread, action: "stop", id: started.id },
  );
  assert.deepEqual(
    calls.find((c) => c.action === "remove"),
    {
      thread,
      action: "remove",
      id: started.id,
    },
  );
  assert.ok(calls.every((c) => c.action !== "list" || c.id === null));
});
