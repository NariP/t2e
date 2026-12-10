import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("saved assistant response renders a table, edits a form locally and puts only the chosen request in the composer", async (t) => {
  const host = await makeWorkspaceHost(t);
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Render report" },
  });
  const spec = {
    root: "card",
    elements: {
      card: { type: "Card", props: { title: "Run results" }, children: ["rows", "note", "ask"] },
      rows: {
        type: "Table",
        props: {
          columns: [
            { key: "case", label: "Case" },
            { key: "status", label: "Result" },
          ],
          rows: [
            { case: "Upload", status: "Pass" },
            { case: "Offline", status: "<b>Check</b>" },
          ],
        },
      },
      note: { type: "TextInput", props: { label: "Note", name: "note" } },
      ask: {
        type: "RequestButton",
        props: { label: "Prepare summary", prompt: "Summarize these checks" },
      },
    },
  };
  const payload = `\`\`\`t2e-ui\n${JSON.stringify(spec)}\n\`\`\``;
  await host.invoke("workspace_mutate", {
    request: { kind: "localExchange", id, text: payload, answer: `Report\n${payload}` },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Render report");
  await view.find(() => view.doc.querySelector("article table"), "assistant response table");
  const messages = [...view.doc.querySelectorAll("article")];
  assert.equal(messages[0].querySelector("table"), null);
  assert.equal(messages[1].querySelectorAll("tbody tr").length, 2);
  assert.equal(messages[1].querySelector("td b"), null);
  assert.ok(messages[1].textContent.includes("<b>Check</b>"));
  await view.field("Note", "Use offline case");
  await view.click("Prepare summary");
  await view.find(
    () =>
      view.doc.querySelector(".thread textarea")?.value ===
      "Summarize these checks\n\nNote: Use offline case",
    "explicit draft",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});

test("an imported conversation with a legacy soffy-ui block renders the same as t2e-ui", async (t) => {
  const host = await makeWorkspaceHost(t);
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Imported report" },
  });
  const spec = JSON.stringify({
    root: "rows",
    elements: {
      rows: {
        type: "Table",
        props: {
          columns: [{ key: "case", label: "Case" }],
          rows: [{ case: "Upload" }, { case: "Offline" }],
        },
      },
    },
  });
  const fence = (language) => `\`\`\`${language}\n${spec}\n\`\`\``;
  await host.invoke("workspace_mutate", {
    request: {
      kind: "localExchange",
      id,
      text: "Show",
      answer: `Legacy\n${fence("soffy-ui")}\nCurrent\n${fence("t2e-ui")}`,
    },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Imported report");
  const tables = await view.find(() => {
    const found = [...view.doc.querySelectorAll("article table")];
    return found.length === 2 && found;
  }, "legacy and current tables");
  assert.equal(tables[0].outerHTML, tables[1].outerHTML);
  assert.equal(tables[0].querySelectorAll("tbody tr").length, 2);
  assert.equal(view.doc.body.textContent.includes("soffy-ui"), false);
});

test("an installed add-on responds inside a conversation; header and popup open only their registered tabs", async (t) => {
  const host = await makeWorkspaceHost(t);
  const request = {
    op: "install",
    origin: "local:/fixture/review",
    context: null,
    bundle: {
      manifest: {
        kind: "addon",
        packageId: "lab",
        schemaVersion: 1,
        name: "Lab",
        version: "1.0.0",
        panels: [
          { id: "read", title: "Results", entry: "views/table.json" },
          { id: "notes", title: "Notes", entry: "views/list.json" },
        ],
        headers: [
          { id: "results", title: "Open results", panel: "read" },
          { id: "notes", title: "Open notes", placement: "menu", panel: "notes" },
        ],
      },
      files: {
        "views/list.json": { type: "list", items: ["Notes ready"] },
        "views/table.json": {
          type: "table",
          columns: ["Case", "Status"],
          rows: [
            ["A", "Pass"],
            ["B", "<strong>Check</strong>"],
          ],
        },
      },
    },
  };
  const item = await host.invoke("artifact_library", { request });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Addon results" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Addon results");
  await view.find(() => view.doc.querySelector(".thread textarea:not(:disabled)"), "composer");
  await view.field("Message", "애드온 블록 Lab | read");
  await view.click("Send");
  const frame = await view.find(
    () => view.doc.querySelector('article iframe[title="Results"]'),
    "message block",
  );
  assert.equal(frame.getAttribute("sandbox"), "");
  const doc = new view.doc.defaultView.DOMParser().parseFromString(
    frame.getAttribute("srcdoc"),
    "text/html",
  );
  assert.deepEqual(
    [...doc.querySelectorAll("tbody tr")].map((r) => r.textContent),
    ["APass", "B<strong>Check</strong>"],
  );
  assert.equal(doc.querySelector("strong"), null);
  await view.click("Open results");
  const dock = view.doc.querySelector('aside[aria-label="Installed add-ons"]');
  assert.equal(dock.querySelector("h2").textContent, "Results");
  assert.equal(
    [...dock.querySelectorAll("button")].some((b) => b.textContent === "Open notes"),
    false,
  );
  await view.click("Add-on menu");
  await view.click("Open notes");
  assert.equal(dock.querySelector("h2").textContent, "Notes");
  await view.field("Message", "Keep typing");
  assert.equal(dock.querySelector("h2").textContent, "Notes");
  const rows = await host.invoke("workspace_query", { request: { kind: "messages", id } });
  assert.ok(rows.find((m) => m.role === "assistant").text.includes(item.id));
  assert.equal(host.calls.filter((c) => c.command === "run_artifact_action").length, 0);
});

test("the slider block runs inside the packaged sandbox, updates its own chart and ignores unregistered messages", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const { JSDOM } = await import("jsdom");
  const { Script } = await import("node:vm");
  const host = await makeWorkspaceHost(t);
  const doc = {
    type: "simulator",
    label: "Quantity",
    min: 1,
    max: 10,
    initial: 2,
    values: [1, 3, 2],
  };
  const bundle = {
    manifest: {
      schemaVersion: 1,
      kind: "addon",
      name: "Graph",
      packageId: "graph",
      version: "1.0.0",
      panels: [{ id: "main", title: "Graph view", entry: "views/graph.json" }],
    },
    files: { "views/graph.json": doc },
  };
  const item = await host.invoke("artifact_library", {
    request: { op: "install", context: null, origin: "local:/fixture/graph", bundle },
  });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Plot inputs" },
  });
  await host.invoke("workspace_mutate", {
    request: {
      kind: "localExchange",
      id,
      text: "Show chart",
      answer: ["```t2e-addon", JSON.stringify({ id: item.id, panel: "main" }), "```"].join("\n"),
    },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Workspace");
  await view.click("Plot inputs");
  const frame = await view.find(
    () => view.doc.querySelector("article iframe"),
    "interactive message",
  );
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  const sandbox = new JSDOM(await readFile("public/addon-simulator.html", "utf8"), {
    url: frame.src,
    runScripts: "outside-only",
  });
  t.after(() => sandbox.window.close());
  new Script(await readFile("public/addon-simulator.js", "utf8")).runInContext(
    sandbox.getInternalVMContext(),
  );
  const input = sandbox.window.document.querySelector("input");
  const chart = sandbox.window.document.querySelector("polyline");
  const before = chart.getAttribute("points");
  input.value = "8";
  input.dispatchEvent(new sandbox.window.Event("input"));
  assert.notEqual(chart.getAttribute("points"), before);
  assert.equal(sandbox.window.document.querySelector("output").textContent, "8");
  view.doc.defaultView.dispatchEvent(
    new view.doc.defaultView.MessageEvent("message", {
      data: { action: "anotherAddon", method: "invoke" },
    }),
  );
  assert.equal(host.calls.filter((c) => c.command === "run_artifact_action").length, 0);
});

test("the full thirty-component catalog renders in a saved conversation with real scoped records and explicit controls", async (t) => {
  const host = await makeWorkspaceHost(t);
  const act = (request) => host.invoke("workspace_mutate", { request });
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "personal",
      organizations: [{ id: "personal", name: "Personal", color: "#228855" }],
      accounts: [],
      defaults: [],
    },
  });
  const project = (await act({ kind: "connectProject", org: "personal", path: host.root })).id;
  const bot = (await act({ kind: "newBot", org: "personal", name: "Review bot" })).id;
  const botThread = (await act({ kind: "newThread", space: bot, title: "QA queue" })).id;
  await act({
    kind: "delegate",
    from: botThread,
    project,
    text: "Check invoice",
    request: "review-invoice",
  });
  await act({
    kind: "saveEntry",
    entry: {
      id: null,
      org: "personal",
      project,
      kind: "todo",
      day: "2026-12-09",
      tag: "",
      title: "Check release",
      body: "",
      source: null,
    },
  });
  const routines = await host.invoke("routines_control", {
    organization: "personal",
    action: {
      kind: "save",
      id: null,
      enabled: true,
      spec: {
        name: "Review tomorrow",
        project,
        thread: null,
        prompt: "Review report",
        options: { runner: "codex", model: "" },
        trigger: { kind: "clock", at: Math.floor(Date.now() / 1000) + 3600, repeat: "once" },
      },
    },
  });
  const types = {
    Stack: {},
    Card: { title: "Catalog overview" },
    Heading: { text: "Highlights" },
    Text: { text: "<img src=x onerror=example()>" },
    Badge: { text: "Ready" },
    Metric: { label: "Jobs", value: "4" },
    Divider: {},
    Link: { label: "External dashboard", url: "https://example.invalid/" },
    Chart: {
      title: "Cases",
      type: "line",
      data: [
        { label: "One", value: -3 },
        { label: "Two", value: 2 },
      ],
    },
    TodoBoard: { period: "day", date: "2026-12-09" },
    Routine: { id: routines[0].id },
    Bot: { id: bot },
    BotTasks: { id: bot },
    TextInput: { name: "name", label: "Reviewer", initial: "Lee" },
    SelectInput: { name: "region", label: "Region", options: [{ value: "west", label: "West" }] },
    Grid: {},
    Tabs: { labels: ["Day", "Week"] },
    Details: { summary: "Notes" },
    Callout: { text: "Small sample" },
    Code: { code: "<script>example()</script>" },
    Table: { columns: [{ key: "v", label: "State" }], rows: [{ v: "Saved" }] },
    KeyValue: { items: [{ label: "Owner", value: "Team" }] },
    List: { items: [{ title: "Review" }] },
    Progress: { label: "Coverage", value: 75 },
    Steps: { items: [{ title: "Check", status: "current" }] },
    Timeline: { items: [{ time: "10:00", title: "Build" }] },
    Compare: {
      columns: [
        { title: "A", points: ["First"] },
        { title: "B", points: ["Second"] },
      ],
    },
    Image: { url: "https://example.invalid/picture", alt: "Picture" },
    Choices: { options: [{ label: "Review later", prompt: "Review later please" }] },
    RequestButton: { label: "Draft next step", prompt: "Prepare review" },
  };
  const elements = Object.fromEntries(
    Object.entries(types).map(([type, props]) => [type, { type, props }]),
  );
  elements.Stack.children = Object.keys(types).filter((k) => k !== "Stack");
  elements.Tabs.children = ["tab1", "tab2"];
  elements.tab1 = { type: "Text", props: { text: "Day tab content" } };
  elements.tab2 = { type: "Text", props: { text: "Week tab content" } };
  const { id } = await act({ kind: "newThread", space: "today:personal", title: "All components" });
  const msg = ["```t2e-ui", JSON.stringify({ root: "Stack", elements }), "```"].join("\n");
  await act({ kind: "localExchange", id, text: "Catalog", answer: msg });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Workspace");
  await view.click("All components");
  await view.find(
    () => view.doc.body.textContent.includes("Check invoice"),
    "delegated tasks loaded from the saved bot",
  );
  for (const label of [
    "Review tomorrow",
    "Review bot",
    "Check release",
    "Small sample",
    "Day tab content",
  ])
    await view.find(() => view.doc.body.textContent.includes(label), label);
  assert.equal(view.doc.querySelector("article img"), null);
  assert.ok(view.doc.querySelector("article polyline"));
  assert.equal(view.doc.querySelector("article progress").value, 75);
  await view.click("Week");
  await view.find(() => view.doc.body.textContent.includes("Week tab content"), "active tab");
  await view.field("Region", "west");
  await view.click("Draft next step");
  await view.find(
    () => view.doc.querySelector(".thread textarea")?.value.includes("Region: west"),
    "form values",
  );
  await view.click("Review later");
  await view.find(
    () => view.doc.querySelector(".thread textarea")?.value === "Review later please",
    "chosen action",
  );
  const wrong = await host.invoke("workspace_query", {
    request: { kind: "botTasks", id: bot, org: "other", project: null },
  });
  assert.deepEqual(wrong, []);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
});
