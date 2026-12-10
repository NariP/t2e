import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("queued edits and holds survive a restart and release exactly one revised message through the conversation", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Queue review" },
  });
  let paused = true;
  const adapter = {
    invoke: (command, args) =>
      command === "workspace_drain" && paused ? Promise.resolve(null) : host.invoke(command, args),
  };
  const code = await buildDesktop();
  const open = async () => {
    const v = mountDesktop(code, adapter);
    t.after(v.close);
    await v.click("Queue review");
    await v.click("Queued messages");
    return v;
  };
  const a = await open();
  await a.field("Follow-up message", "Early draft");
  await a.click("Queue message");
  await a.click("Edit");
  await a.field("Follow-up message", "Final copy");
  await a.click("Save changes");
  await a.click("Hold");
  await a.button("Release");
  a.close();
  const b = await open();
  await b.button("Release");
  paused = false;
  await b.click("Release");
  await b.find(
    () => !b.doc.querySelector('[aria-label="Follow-up queue"]').textContent.includes("Final copy"),
    "drained queue",
  );
  const messages = await host.invoke("workspace_query", { request: { kind: "messages", id } });
  assert.deepEqual(
    messages.map((m) => m.text),
    ["Final copy", "Local runner response"],
  );
  await host.invoke("workspace_drain", { id });
  assert.equal(
    (await host.invoke("workspace_query", { request: { kind: "messages", id } })).length,
    2,
  );
});
