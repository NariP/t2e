import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

const fence = (type, value) =>
  [`\`\`\`${type}`, typeof value === "string" ? value : JSON.stringify(value), "```"].join("\n");
test("saved response restores native cards, confines references and lets only a chosen action fill the draft", async (t) => {
  const host = await makeWorkspaceHost(t);
  const call = (kind, args) => host.invoke(kind, args);
  const act = (request) => call("workspace_mutate", { request });
  const org = "personal";
  await call("write_profile_section", {
    section: "organizations",
    value: {
      current: org,
      organizations: [{ id: org, name: "Personal", color: "#235588" }],
      accounts: [],
      defaults: [],
    },
  });
  const bot = (await act({ kind: "newBot", org, name: "Card reader" })).id;
  const thread = (await act({ kind: "newThread", space: bot, title: "Card archive" })).id;
  const project = (await act({ kind: "connectProject", org, path: host.root })).id;
  await act({
    kind: "saveEntry",
    entry: {
      id: null,
      org,
      project: null,
      kind: "journal",
      title: "Saved field note",
      body: "Details",
      day: "2026-12-09",
      tag: "",
      source: null,
    },
  });
  const routine = (
    await call("routines_control", {
      organization: org,
      action: {
        kind: "save",
        id: null,
        enabled: true,
        spec: {
          name: "Weekly check",
          project,
          thread: null,
          prompt: "Review",
          options: { runner: "codex", model: "" },
          trigger: { kind: "clock", at: Math.floor(Date.now() / 1000) + 3600, repeat: "once" },
        },
      },
    })
  )[0].id;
  const flow = (
    await call("bot_flow", {
      thread,
      action: {
        op: "propose",
        id: crypto.randomUUID(),
        draft: { title: "Saved plan", steps: [{ kind: "user", title: "Review request" }] },
        options: { runner: "codex", model: "", effort: null },
      },
    })
  ).flows[0].id;
  await call("today_control", {
    organization: org,
    action: { kind: "saveDraft", text: "Stored project brief", runner: "codex", done: false },
  });
  const answer = [
    fence("mermaid", "flowchart LR\nA[Queue] --> B[Done]"),
    fence("t2e-git", {
      op: "rebase",
      result: "done",
      state: { branch: "feature/report", base: "main", ahead: 2, behind: 0 },
    }),
    fence("t2e-pr-stack", {
      branch: "feature/report",
      root: "main",
      prs: [
        { number: 41, title: "Add chart", head: "charts", base: "main", state: "OPEN", ci: "pass" },
      ],
    }),
    fence("t2e-review", {
      verdict: "fix",
      summary: "Handle retries",
      design: "design",
      review: "review",
      issues: [{ where: "Queue", text: "Persist the receipt" }],
    }),
    fence("t2e-plan", { botId: bot, planId: flow }),
    fence("t2e-flow", { id: flow }),
    fence("t2e-bot", { id: bot }),
    fence("t2e-routine", { id: routine }),
    fence("t2e-bot-tasks", { id: bot }),
    fence("t2e-journal", { date: "2026-12-09", period: "day" }),
    fence("t2e-telegram", { org: "foreign" }),
    fence("t2e-next", [{ type: "reply", label: "Draft retry", prompt: "Review failed items" }]),
    fence("mermaid", "flowchart LR\nclick A callback"),
    fence("t2e-git", { op: "bad" }),
    fence("t2e-saved", {}),
    fence("t2e-next", [
      {
        type: "bot_run",
        botId: bot,
        projectId: project,
        label: "Review approval",
        prompt: "Fixture approval request",
      },
    ]),
    fence("t2e-next", {
      options: [
        {
          type: "bot_run",
          botId: bot,
          projectId: project,
          label: "Delegate report",
          prompt: "Prepare scoped report",
        },
      ],
    }),
  ].join("\n");
  await act({ kind: "localExchange", id: thread, text: "Show saved cards", answer });
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.click("Workspace");
  await ui.click("Card reader");
  await ui.click("Card archive");
  await ui.find(() => ui.doc.querySelector('[aria-label="Git result"]'), "saved git card");
  const card = (label) => ui.doc.querySelector(`[aria-label="${label}"]`);
  for (const [label, value] of [
    ["Git result", "feature/report"],
    ["Pull request stack", "#41"],
    ["Design review", "Persist the receipt"],
    ["Plan", "Saved plan"],
    ["Flow", "Review request"],
    ["Bot", "Card reader"],
    ["Routine", "Weekly check"],
    ["Journal", "Saved field note"],
    ["Telegram", "organization"],
    ["Saved requests", "Stored project brief"],
  ])
    await ui.find(() => card(label)?.textContent.includes(value), label);
  assert.equal(card("Diagram").querySelector("iframe").getAttribute("sandbox"), "allow-scripts");
  assert.equal(ui.doc.querySelectorAll("[data-invalid-card]").length, 2);
  assert.equal(card("Telegram").querySelector("button"), null);
  await ui.click("Draft retry");
  await ui.find(
    () => ui.doc.querySelector(".thread textarea")?.value === "Review failed items",
    "action draft",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
  await ui.click("Delegate report");
  await ui.find(() => ui.doc.body.textContent.includes("Task completed"), "scoped project task");
  const relations = await call("workspace_query", { request: { kind: "relations", id: thread } });
  assert.equal(relations.filter((r) => r.childSpace === project && r.state === "done").length, 1);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
  const packet = host.calls.find(
    (c) => c.command === "workspace_mutate" && c.args?.request?.kind === "cardTask",
  ).args.request;
  const replay = await act(packet);
  assert.equal(replay.state, "done");
  await assert.rejects(
    act({ ...packet, source: packet.source.replace("Prepare scoped report", "Different request") }),
    /absent/,
  );
  await ui.click("Review approval");
  await ui.find(() => ui.doc.body.textContent.includes("Task is waiting"), "pending task status");
  const pending = (
    await call("workspace_query", { request: { kind: "relations", id: thread } })
  ).find((r) => r.state === "ready");
  const [decision] = await call("workspace_query", {
    request: { kind: "pendingDecisions", thread: pending.child },
  });
  await act({ kind: "answerDecision", thread: pending.child, id: decision.id, answer: "deny" });
  await ui.click("Check task status");
  await ui.find(
    () => ui.doc.body.textContent.includes("Task cancelled"),
    "persisted cancelled status",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 2);
  await call("write_profile_section", {
    section: "preferences",
    value: { privacy: { enabled: true, organizations: ["personal"], bots: [] } },
  });
  await assert.rejects(act(packet), /visible/);
  assert.equal(
    (await call("workspace_query", { request: { kind: "relations", id: thread } })).length,
    2,
  );
});
