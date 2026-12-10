import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("a hard subscription limit switches runner without losing conversation history or recording the user's request twice", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "claude", language: "en", guideFinished: true },
  });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Limits" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Limits");
  await view.field("Message", "Fixture exhausted subscription");
  await view.click("Send");
  await view.find(
    () => view.doc.body.textContent.includes("Alternate runner finished"),
    "alternate reply",
  );
  assert.ok(view.doc.body.textContent.includes("Continuing this conversation with Codex"));
  const messages = await host.invoke("workspace_query", { request: { kind: "messages", id } });
  assert.deepEqual(
    messages.map((m) => m.role),
    ["user", "system", "assistant"],
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});
