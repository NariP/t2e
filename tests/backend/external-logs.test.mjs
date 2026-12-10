import assert from "node:assert/strict";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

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
  const { id: project } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: repo },
  });
  assert.deepEqual(await host.invoke("external_sources", { project }), []);
  const thread = await host.invoke("external_choose", { project });
  const sources = await host.invoke("external_sources", { project });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].thread, thread);
  assert.equal(sources[0].file, "synthetic-conversation.jsonl");
  assert.equal(sources[0].error, "");
  const texts = async () =>
    (await host.invoke("workspace_query", { request: { kind: "messages", id: thread } })).map(
      (m) => m.text,
    );
  assert.deepEqual(await texts(), ["Imported question"]);
  assert.equal(await host.invoke("fixture_external_tick", {}), false);
  await appendFile(
    src,
    `${JSON.stringify({ ...row, type: "assistant", uuid: "second", message: { content: "Updated by the external app" } })}\n`,
  );
  assert.equal(await host.invoke("fixture_external_tick", {}), true);
  assert.deepEqual(await texts(), ["Imported question", "Updated by the external app"]);
  await host.invoke("external_stop", { project, thread });
  assert.deepEqual(await host.invoke("external_sources", { project }), []);
  await appendFile(
    src,
    `${JSON.stringify({ ...row, uuid: "third", message: { content: "Written after the link ended" } })}\n`,
  );
  assert.equal(await host.invoke("fixture_external_tick", {}), false);
  assert.deepEqual(await texts(), ["Imported question", "Updated by the external app"]);
});
