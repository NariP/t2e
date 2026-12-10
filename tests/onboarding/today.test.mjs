import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("Today keeps saved requests without submitting them, and a bot’s daily report settings survive reopening", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const { id: bot } = await host.invoke("workspace_mutate", {
    request: { kind: "newBot", org: "personal", name: "Planner" },
  });
  const code = await buildDesktop();
  const ui = mountDesktop(code, host);
  t.after(ui.close);
  await ui.button("Planner");
  await ui.field("Organization", "personal");
  await ui.click("Saved requests");
  await ui.field("Request draft", "Check tomorrow’s build");
  await ui.click("Save request");
  await ui.find(() => ui.doc.body.textContent.includes("Check tomorrow’s build"), "saved draft");
  await ui.click("Planner");
  await ui.click("Daily report");
  await ui.field("Report time", "19:30");
  await ui.click("Enable daily report");
  await ui.find(
    () =>
      host.calls.some((c) => c.command === "today_control" && c.args.action.kind === "setReport"),
    "saved schedule",
  );
  assert.deepEqual(
    await host.invoke("today_control", {
      organization: "personal",
      action: { kind: "report", bot },
    }),
    { enabled: true, time: "19:30" },
  );
  ui.close();
  const reopen = mountDesktop(code, host);
  t.after(reopen.close);
  await reopen.click("Saved requests");
  await reopen.find(
    () => reopen.doc.body.textContent.includes("Check tomorrow’s build"),
    "reopened request",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});

test("a Today meeting invites only named bots and shows both rounds and their summary in the original chat", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  for (const name of ["Writer", "Review Lead"])
    await host.invoke("workspace_mutate", { request: { kind: "newBot", org: "personal", name } });
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.button("Writer");
  await ui.field("Organization", "personal");
  await ui.button("Saved requests");
  await ui.click("New conversation");
  await ui.field("Name", "Meeting");
  await ui.click("Save");
  await ui.find(() => ui.doc.querySelector("textarea:not(:disabled)"), "conversation");
  await ui.field("Message", "@Writer @{Review Lead} review the proposal");
  await ui.click("Send");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].some((a) =>
        a.textContent.includes("Meeting summary"),
      ),
    "meeting summary",
  );
  assert.equal(host.calls.filter((c) => c.command === "today_dialogue").length, 1);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});

test("manual service balance persists in Usage and is part of the organization briefing", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true, chrome: {} },
  });
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.click("Usage");
  await ui.find(() => ui.doc.querySelector('option[value="personal"]'), "personal org");
  await ui.field("Usage organization", "personal");
  await ui.field("Service", "Example");
  await ui.field("Amount", "24.75");
  await ui.field("Unit", "USD");
  await ui.click("Save balance");
  await ui.find(() => ui.doc.body.textContent.includes("24.75 USD"), "manual balance");
  assert.equal(host.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  await ui.click("Workspace");
  await ui.field("Organization", "personal");
  await ui.button("Saved requests");
  await ui.click("New conversation");
  await ui.field("Name", "Briefing");
  await ui.click("Save");
  await ui.find(() => ui.doc.querySelector("textarea:not(:disabled)"), "chat");
  await ui.field("Message", "/briefing");
  await ui.click("Send");
  await ui.find(
    () =>
      [...ui.doc.querySelectorAll("article")].some((a) =>
        a.textContent.includes("Local meeting response"),
      ),
    "briefing response",
  );
});

test("usage separates app and direct CLI receipts and opens local logs only on explicit request", async (t) => {
  const unexpected = [];
  let direct = 0;
  const wrapped = {
    invoke: async (c, args) => {
      if (c === "read_profile_section" || c === "release_status" || c === "storage_notice")
        return null;
      if (c === "artifact_library" && args.request.op === "list") return [];
      if (c === "workspace_query" && ["bots", "projects", "threads"].includes(args.request.kind))
        return [];
      if (c === "inbox_action" && args.request.kind === "calendarAgenda")
        return { events: [], unavailable: [] };
      if (c === "inbox_action" && args.request.kind === "summary") return [];
      if (c !== "usage_tokens") {
        unexpected.push(c);
        throw new Error("Unexpected usage fixture command");
      }
      if (args.includeDirect) direct++;
      return {
        since: 0,
        through: 1,
        rows: [
          { provider: "codex", model: "model", source: "app", tokens: 42, usd: 0.001 },
          { provider: "claude", model: "sample", source: "direct", tokens: 25, usd: null },
        ],
        limits: [{ provider: "codex", bucket: "primary", used: 50, resetsAt: 1999999999, seen: 1 }],
      };
    },
  };
  const ui = mountDesktop(await buildDesktop(), wrapped);
  t.after(ui.close);
  await ui.click("Usage");
  await ui.click("Show stored usage");
  await ui.find(
    () => ui.doc.body.textContent.includes("42") && ui.doc.body.textContent.includes("50%"),
    "tokens and quota",
  );
  assert.equal(direct, 0);
  await ui.click("Include direct Claude and Codex usage");
  await ui.find(() => direct === 1, "explicit local logs");
  assert.deepEqual(unexpected, []);
});
