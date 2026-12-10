import assert from "node:assert/strict";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("an opted-in bot requests one approval at the design-to-build boundary and only then assigns its recommended next local task", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", stage: "complete", chrome: {} },
  });
  const act = (request) => host.invoke("workspace_mutate", { request });
  const control = (operation) =>
    host.invoke("today_control", {
      organization: "personal",
      action: { kind: "bot", operation },
    });
  const bot = (await act({ kind: "newBot", org: "personal", name: "Lead" })).id;
  const { id: project } = await act({ kind: "connectProject", org: "personal", path: host.root });
  const { id: parent } = await act({ kind: "newThread", space: bot, title: "Release plan" });
  assert.equal((await control({ kind: "details", bot })).autonomous, false);
  await control({ kind: "autonomy", bot, enabled: true });
  assert.equal((await control({ kind: "details", bot })).autonomous, true);
  const { id: child } = await act({
    kind: "delegate",
    from: parent,
    project,
    text: "Design a release summary",
    request: "design-fixture",
  });
  await host.invoke("workspace_run", {
    request: { id: child, request: "design-fixture", text: "Design a release summary" },
    options: { runner: "codex", model: "", effort: null },
  });
  const selection = {
    phase: "build",
    text: "Write a local summary",
    recommendation: "Use the agreed wording",
    risk: "read",
  };
  await host.invoke("fixture_bot_tick", {
    reply: "Choosing the next step.",
    tools: [{ action: "bot_next", args: selection }],
  });
  assert.equal(await host.invoke("fixture_bot_tick", { reply: "Should not start" }), null);
  const tasks = () =>
    host.invoke("workspace_query", {
      request: { kind: "botTasks", id: bot, org: "personal", project },
    });
  assert.equal((await tasks()).length, 1);
  const { next } = await control({ kind: "details", bot });
  assert.equal(next.length, 1);
  assert.equal(next[0].design, true);
  assert.equal(next[0].text, selection.text);
  assert.equal(next[0].recommendation, selection.recommendation);
  assert.equal(next[0].risk, selection.risk);
  await control({ kind: "decideNext", bot, id: next[0].id, approve: true });
  assert.deepEqual((await control({ kind: "details", bot })).next, []);
  await host.invoke("fixture_bot_tick", { reply: "Finished local summary" });
  const items = await tasks();
  assert.equal(items.length, 2);
  assert.ok(items.every((item) => item.detail === "done"));
  await host.invoke("fixture_bot_tick", { reply: "All requested steps complete." });
  assert.equal(await host.invoke("fixture_bot_tick", { reply: "No more work" }), null);
});
