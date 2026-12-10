import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";
test("bot proposal approval, motion choice, scope, role routing and roster order survive app reopen", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", stage: "complete", chrome: {} },
  });
  const one = await host.invoke("workspace_mutate", {
    request: { kind: "newBot", name: "Base", org: "personal" },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today:personal", title: "Dispatch" },
  });
  const bundle = await buildDesktop();
  const ui = mountDesktop(bundle, host, { path: "/#workspace" });
  t.after(ui.close);
  await ui.button("Base");
  await ui.field("Organization", "personal");
  await ui.click("Bot proposals");
  await ui.field("Proposed name", "Editor");
  await ui.field("Responsibility", "review release writing");
  await ui.click("Propose definition");
  await ui.button("Approve bot definition");
  assert.equal(
    [...ui.doc.querySelectorAll("aside button")].some((b) => b.textContent === "Editor"),
    false,
  );
  await ui.click("Approve bot definition");
  await ui.click("Editor");
  await ui.click("Bot settings");
  const check = await ui.find(
    () =>
      [...ui.doc.querySelectorAll("label")].find((l) => l.textContent === "Animate spirit")
        ?.control,
    "bot motion",
  );
  check.click();
  await ui.find(() => !check.checked, "motion off");
  await ui.click("Today");
  await ui.click("Dispatch");
  await ui.field("Message", "review release writing");
  await ui.click("Send");
  await ui.find(
    () => ui.doc.querySelector(".page-bots .work-project-heading h2")?.textContent === "Editor",
    "routed to role",
  );
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].some((a) =>
        a.textContent.includes("Local runner response"),
      ),
    "routed local response",
  );
  const editor = await ui.button("Editor");
  editor.dispatchEvent(
    new ui.doc.defaultView.KeyboardEvent("keydown", {
      key: "ArrowUp",
      altKey: true,
      bubbles: true,
    }),
  );
  await ui.find(
    () => host.calls.some((c) => c.args.action?.operation?.kind === "reorder"),
    "reorder saved",
  );
  const changes = await host.invoke("workspace_query", { request: { kind: "bots" } });
  const first = changes.find((b) => b.org === "personal");
  assert.equal(first.name, "Editor");
  assert.equal(first.motion, false);
  assert.equal(first.line, "Local runner response");
  assert.notEqual(first.id, one.id);
  ui.close();
  const reopened = mountDesktop(bundle, host, { path: "/#workspace" });
  t.after(reopened.close);
  const restored = await reopened.button("Editor");
  assert.equal(restored.querySelector(".bot-spirit").dataset.motion, "false");
  assert.equal(restored.parentElement.querySelector("small").textContent, "Local runner response");
});

test("an opted-in bot requests one approval at the design-to-build boundary and only then assigns its recommended next local task", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", stage: "complete", chrome: {} },
  });
  const act = (request) => host.invoke("workspace_mutate", { request });
  const bot = (await act({ kind: "newBot", org: "personal", name: "Lead" })).id;
  const { id: project } = await act({ kind: "connectProject", org: "personal", path: host.root });
  const { id: parent } = await act({ kind: "newThread", space: bot, title: "Release plan" });
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#workspace", events: true });
  t.after(ui.close);
  await ui.click("Lead");
  await ui.click("Bot settings");
  const toggle = await ui.find(
    () =>
      [...ui.doc.querySelectorAll("label")].find((l) =>
        l.textContent.includes("Continue with the connected AI"),
      )?.control,
    "opt-in control",
  );
  toggle.click();
  await ui.find(() => toggle.checked, "opted in");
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
    kind: "next",
    phase: "build",
    text: "Write a local summary",
    recommendation: "Use the agreed wording",
    risk: "read",
  };
  await host.invoke("fixture_bot_tick", {
    reply: `\`\`\`t2e-bot\n${JSON.stringify(selection)}\n\`\`\``,
  });
  assert.equal(await host.invoke("fixture_bot_tick", { reply: "Should not start" }), null);
  ui.emit("t2e:jobs", {});
  await ui.button("Approve next task");
  assert.ok(
    ui.doc.body.textContent.includes("Proceed to implementation with the recommendations?"),
  );
  await ui.click("Approve next task");
  await host.invoke("fixture_bot_tick", { reply: "Finished local summary" });
  const items = await host.invoke("workspace_query", {
    request: { kind: "botTasks", id: bot, org: "personal", project },
  });
  assert.equal(items.length, 2);
  assert.ok(items.every((item) => item.detail === "done"));
  await host.invoke("fixture_bot_tick", { reply: "All requested steps complete." });
  assert.equal(await host.invoke("fixture_bot_tick", { reply: "No more work" }), null);
});
