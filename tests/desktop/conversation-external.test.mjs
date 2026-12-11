import assert from "node:assert/strict";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  folder,
  pause,
  problems,
  until,
} from "./conversation-helpers.mjs";

test("F01-11 external conversation log attaches from the Resume panel, syncs appended turns, and stops syncing when detached", async (t) => {
  const app = await conversationApp(t);
  const repo = await folder(app, "external-repo");
  const src = join(app.root, "synthetic-conversation.jsonl");
  const row = {
    type: "user",
    uuid: "first",
    cwd: repo,
    sessionId: "90880c0e-f73f-49d6-a464-8ee9cc100f9c",
    message: { content: "Imported question" },
  };
  await writeFile(src, `${JSON.stringify(row)}\n`);
  const { id: project } = await app.backend.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: repo },
  });

  const view = await app.restart();
  const ui = dom(view);
  const panel = () => view.doc.getElementById("workbench-panel");
  await ui.openProjects();
  await ui.click("external-repo");
  await ui.send("/resume");
  const claudeBtn = await until(
    () =>
      [...(panel()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent.trim() === "Claude Code",
      ),
    "Claude Code source button",
  );
  claudeBtn.click();
  const attachBtn = await until(
    () =>
      [...(panel()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent.trim() === "대화 기록 파일 연결",
      ),
    "external choose button",
  );
  attachBtn.click();
  await until(
    () => view.doc.querySelector(".desk-pane.focused")?.textContent.includes("Imported question"),
    "imported external conversation opens with first turn",
  );
  const sources = await app.backend.invoke("external_sources", { project });
  assert.equal(sources.length, 1);
  const thread = sources[0].thread;

  await appendFile(
    src,
    `${JSON.stringify({
      ...row,
      type: "assistant",
      uuid: "second",
      message: { content: "Updated by the external app" },
    })}\n`,
  );
  const ticked = await app.backend.invoke("fixture_external_tick", {});
  assert.equal(ticked, true);
  view.emit("external-log-changed");
  await until(
    () =>
      view.doc
        .querySelector(".desk-pane.focused")
        ?.textContent.includes("Updated by the external app"),
    "appended turn synced to UI",
  );

  await app.backend.invoke("external_stop", { project, thread });
  assert.deepEqual(await app.backend.invoke("external_sources", { project }), []);
  await appendFile(
    src,
    `${JSON.stringify({
      ...row,
      uuid: "third",
      message: { content: "Written after stop sync" },
    })}\n`,
  );
  await pause(100);
  assert.equal(await app.backend.invoke("fixture_external_tick", {}), false);
  view.emit("external-log-changed");
  await pause(100);
  assert.ok(
    !view.doc.querySelector(".desk-pane.focused")?.textContent.includes("Written after stop sync"),
  );
  assert.deepEqual(
    (await ask(app, { kind: "messages", id: thread })).map((m) => m.text),
    ["Imported question", "Updated by the external app"],
  );
  assert.deepEqual(problems(app), []);
});
