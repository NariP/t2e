import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  ask,
  conversationApp,
  dom,
  folder,
  problems,
  until,
} from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

const render = "while [ ! -f release-render ]; do sleep 0.05; done; echo rendered synthetic frames";

test("an agent's background_run starts the project's package.json script by name outside the conversation, runs at most two at once, and each finish shows in the same conversation", async (t) => {
  const app = await conversationApp(t);
  const path = await folder(app, "render-site", {
    "package.json": JSON.stringify({ scripts: { render, lint: "echo lint ok" } }),
  });
  let jobs = async () => [];
  cleanup(t, async () => {
    await writeFile(join(path, "release-render"), "go");
    await until(
      async () => (await jobs()).every((r) => !["queued", "starting", "running"].includes(r.state)),
      "background jobs to stop",
    );
  });
  const { id: project } = await act(app, { kind: "connectProject", org: "personal", path });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "렌더링 세 번 돌려 줘": ids.map((requestId) => ({
        action: "background_run",
        args: { command: "render", requestId },
      })),
      "셸 명령 돌려 줘": [
        { action: "background_run", args: { command: "rm -rf build", requestId: randomUUID() } },
      ],
    }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("render-site");
  await ui.send("렌더링 세 번 돌려 줘");
  await ui.shows("Local runner response");
  const [thread] = await ask(app, { kind: "threads", space: project, search: "", archived: false });
  jobs = async () =>
    (await app.backend.invoke("project_background", { thread: thread.id, action: { op: "list" } }))
      .jobs;
  const states = await until(async () => {
    const rows = await jobs();
    const count = (s) => rows.filter((r) => r.state === s).length;
    return count("running") === 2 && count("queued") === 1 ? rows : null;
  }, "two running and one waiting");
  assert.deepEqual(new Set(states.map((r) => r.id)), new Set(ids));
  assert.ok(states.every((r) => r.recipe === "render"));
  assert.ok(!ui.text().includes("render · complete"), "nothing reported before the job ends");

  await writeFile(join(path, "release-render"), "go");
  await until(
    async () => (await jobs()).every((r) => r.state === "complete"),
    "all three complete",
    30000,
  );
  assert.ok((await jobs()).every((r) => r.code === 0 && r.output === "rendered synthetic frames"));
  await until(
    () => ui.text().split("render · complete").length - 1 === 3,
    "three finish notes in the conversation",
    15000,
  );

  await ui.send("셸 명령 돌려 줘");
  const feed = async () => (await ask(app, { kind: "messageFeed", id: thread.id })).messages;
  await until(async () => (await feed()).length >= 7, "second reply");
  assert.equal((await jobs()).length, 3, "a shell command is not started");
  assert.deepEqual(problems(app), []);
});
