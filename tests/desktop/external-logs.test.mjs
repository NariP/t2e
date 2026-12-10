import assert from "node:assert/strict";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("project links the selected external log, receives appended turns, then stops sync", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "test-repository");
  await mkdir(repo);
  const src = join(host.root, "synthetic-conversation.jsonl");
  const row = {
    type: "user",
    uuid: "first",
    cwd: repo,
    sessionId: "90880c0e-f73f-49d6-a464-8ee9cc100f9c",
    message: { content: "Imported question" },
  };
  await writeFile(src, `${JSON.stringify(row)}\n`);
  const view = mountDesktop(await buildDesktop(), host, { events: true });
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Connect folder");
  await view.field("Folder path", repo);
  await view.click("Save");
  await view.click("External conversations");
  await view.click("Link conversation file");
  await view.click("Imported question");
  await appendFile(
    src,
    `${JSON.stringify({ ...row, type: "assistant", uuid: "second", message: { content: "Updated by the external app" } })}\n`,
  );
  assert.equal(await host.invoke("fixture_external_tick", {}), true);
  view.emit("external-log-changed", null);
  await view.find(
    () => view.doc.body.textContent.includes("Updated by the external app"),
    "appended turn",
  );
  await view.click("Stop syncing");
  assert.equal(await host.invoke("fixture_external_tick", {}), false);
});
