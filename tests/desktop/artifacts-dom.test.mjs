import assert from "node:assert/strict";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("built Library registers only a confirmed definition and keeps exported snapshots across restarts", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const code = await buildDesktop();
  const view = mountDesktop(code, backend);
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.find(
    () => view.doc.querySelector('[data-organization="personal"]'),
    "active organization",
  );
  await view.field("New artifact", "workflow");
  await view.click("Create definition");
  const editor = await view.find(() => view.doc.querySelector("textarea"), "package editor");
  const draft = JSON.parse(editor.value);
  draft.manifest.name = "Weekly report";
  draft.manifest.steps = ["Collect totals", "Show results"];
  await view.field("Package definition", JSON.stringify(draft));
  await view.click("Validate and preview");
  await view.click("Close");
  const list = () =>
    backend.invoke("artifact_library", {
      request: { op: "list", context: { organization: "personal" } },
    });
  assert.equal((await list()).length, 0);
  await view.click("Create definition");
  await view.field("Package definition", JSON.stringify(draft));
  await view.click("Validate and preview");
  await view.click("Register artifact");
  await view.button("Export");
  await view.click("Export");
  const out = join(backend.root, "studio", ".out", "workflows", "weekly-report");
  await view.find(() => view.doc.body.textContent.includes(out), "export receipt");
  assert.deepEqual(
    JSON.parse(await readFile(join(out, "artifact.json"), "utf8")).steps,
    draft.manifest.steps,
  );
  await view.click("Edit original");
  draft.manifest.steps = ["Revised report"];
  await view.field("Package definition", JSON.stringify(draft));
  await view.click("Validate and preview");
  await view.click("Save revision");
  await view.button("Edit original");
  const rows = await list();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].bundle.manifest.steps, ["Revised report"]);
  assert.deepEqual(JSON.parse(await readFile(join(out, "artifact.json"), "utf8")).steps, [
    "Collect totals",
    "Show results",
  ]);
  const next = mountDesktop(code, backend);
  t.after(next.close);
  await next.click("Library");
  await next.click("Weekly report · workflow · Studio · v1.0.0");
  await next.find(() => next.doc.body.textContent.includes("Revised report"), "reopened original");
});

test("Calendar actions use the configured account, read selected calendars, and require confirmation for edits", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const code = await buildDesktop();
  const settings = {
    organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
    accounts: ["first", "second"].map((id) => ({
      id,
      label: `Calendar ${id}`,
      owner: "personal",
      scope: ["personal"],
      service: "calendar",
    })),
    current: "personal",
    defaults: [],
  };
  await backend.invoke("write_profile_section", { section: "organizations", value: settings });
  const view = mountDesktop(code, backend);
  t.after(view.close);
  await view.click("Library");
  await view.click("Connect Google Calendar");
  await view.click("Register artifact");
  await view.click("Run action");
  await view.find(
    () => view.doc.body.textContent.includes("Connect an account to this endpoint"),
    "unbound explanation",
  );
  assert.equal(backend.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  await view.click("Connector credentials");
  await view.field("Allow service credentials for this origin", "calendar");
  await view.click("Save credential binding");
  await view.button("Connector credentials");
  await view.click("Run action");
  await view.click("Calendar second · second");
  await view.find(
    () => view.doc.body.textContent.includes("Team review"),
    "selected calendar event",
  );
  let calls = (await readFile(join(backend.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    calls.map((c) => c.account),
    ["second", "second"],
  );
  await view.field("Action", "update");
  await view.field("Event ID", "event");
  await view.field("Current ETag", '"fixture-version"');
  await view.field("Event title", "Moved review");
  await view.click("Run action");
  await view.click("Close");
  assert.equal(backend.calls.filter((c) => c.command === "run_artifact_action").length, 1);
  await view.click("Run action");
  await view.click("Approve action");
  await view.find(
    () => view.doc.querySelector("output")?.textContent.includes("Team review"),
    "updated event",
  );
  calls = (await readFile(join(backend.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "PATCH"],
  );
  assert.equal(calls[2].etag, '"fixture-version"');
  const saved = await backend.invoke("read_profile_section", { section: "organizations" });
  assert.deepEqual(saved.defaults, [{ account: "second", org: "personal", service: "calendar" }]);
});

test("Google sign-in uses a native receipt and binds the account to the reviewed connector", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), backend);
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.find(
    () => view.doc.querySelector('[data-organization="personal"]'),
    "selected organization",
  );
  await view.field("Service connector", "googleGmail");
  await view.click("Connect Gmail");
  await view.click("Register artifact");
  await view.click("Import Google desktop client JSON");
  await view.find(
    () => view.doc.body.textContent.includes("Desktop OAuth client saved."),
    "client imported",
  );
  await view.field("Account name", "Personal inbox");
  await view.click("Sign in with Google");
  await view.find(
    () => view.doc.body.textContent.includes("Connected Personal inbox."),
    "OAuth binding",
  );
  const state = await backend.invoke("read_profile_section", { section: "organizations" });
  assert.equal(state.accounts.length, 1);
  assert.deepEqual(
    [state.accounts[0].label, state.accounts[0].kind, state.accounts[0].service],
    ["Personal inbox", "oauth", "google-gmail"],
  );
  assert.equal(state.connectorBindings[0].keyId, state.accounts[0].id);
  assert.equal(state.connectorBindings[0].origin, "https://www.googleapis.com");
  await view.field("Action", "important");
  await view.click("Run action");
  await view.find(
    () => view.doc.body.textContent.includes("Fixture mail"),
    "normalized Gmail message",
  );
  const requests = (await readFile(join(backend.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    requests.map((r) => r.account),
    [state.accounts[0].id, state.accounts[0].id],
  );
  const calls = backend.calls.filter((e) => e.command === "google_authorize");
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].args).sort(), [
    "connector",
    "label",
    "organization",
    "service",
    "session",
  ]);
});

test("a global add-on survives a tab switch and a rejected update, rendering package data as text", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const pkg = join(backend.root, "fixture-package");
  await mkdir(join(pkg, "views"), { recursive: true });
  const manifest = {
    schemaVersion: 1,
    packageId: "report-tool",
    name: "Report tool",
    version: "1.0.0",
    kind: "addon",
    panels: [{ id: "list", title: "Report table", entry: "views/table.json" }],
    headers: [{ id: "open", title: "Open report table", panel: "list" }],
  };
  const document = {
    type: "table",
    columns: ["Project", "Status"],
    rows: [
      ["Fixture A", "<em>Literal markup</em>"],
      ["Fixture B", "Finished"],
    ],
  };
  await writeFile(join(pkg, "artifact.json"), JSON.stringify(manifest));
  await writeFile(join(pkg, "views/table.json"), JSON.stringify(document));
  const view = mountDesktop(await buildDesktop(), backend);
  t.after(view.close);
  await view.click("Library");
  await view.click("Open local package");
  await view.click("Install package");
  await view.click("Open report table");
  await view.click("Connections");
  const frame = await view.find(
    () => view.doc.querySelector('iframe[title="Report table"]'),
    "open global add-on",
  );
  assert.ok(frame.hasAttribute("sandbox"));
  assert.equal(frame.getAttribute("sandbox"), "");
  assert.ok(frame.getAttribute("srcdoc").includes("&lt;em&gt;Literal markup&lt;/em&gt;"));
  await view.click("Close panel");
  await view.click("Report table");
  await view.click("Library");
  await unlink(join(pkg, "views/table.json"));
  await view.click("Open local package");
  await view.find(
    () => [...view.doc.querySelectorAll('[role="alert"]')].some((el) => el.textContent),
    "missing source error",
  );
  const rows = await backend.invoke("artifact_library", { request: { op: "list", context: null } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bundle.manifest.version, "1.0.0");
  assert.equal(rows[0].owner, null);
  assert.ok(view.doc.querySelector('iframe[title="Report table"]'));
});

test("chat closes connector previews without writing, reuses a registered action in a new conversation and edits the same exported workflow", async (t) => {
  const backend = await makeWorkspaceHost(t);
  await backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "personal",
      organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
      accounts: [],
      defaults: [],
    },
  });
  const view = mountDesktop(await buildDesktop(), backend);
  t.after(view.close);
  await view.click("Workspace");
  async function conversation(title) {
    await view.click("New conversation");
    await view.field("Name", title);
    await view.click("Save");
    await view.find(
      () =>
        [...view.doc.querySelectorAll("h3")].some((el) => el.textContent === title) &&
        view.doc.querySelector(".thread textarea:not(:disabled)"),
      "conversation composer",
    );
  }
  const send = async (message) => {
    await view.field("Message", message);
    await view.click("Send");
  };
  const list = () =>
    backend.invoke("artifact_library", {
      request: { op: "list", context: { organization: "personal" } },
    });
  await conversation("First review");
  await send("이 API 연결해줘 https://catalog.example.invalid/products");
  await view.click("Close");
  assert.equal((await list()).length, 0);
  await send("이 API 연결해줘 https://catalog.example.invalid/products");
  await view.click("Register connector");
  await view.find(
    () => view.doc.body.textContent.includes("Saved catalog.example.invalid."),
    "registration receipt",
  );
  assert.equal((await list()).length, 1);
  await send("Create workflow: Weekly | Aggregate totals");
  await view.click("Save in studio");
  await view.find(() => view.doc.body.textContent.includes("Saved Weekly."), "workflow created");
  await send("artifact export Weekly");
  const out = join(backend.root, "studio", ".out", "workflows", "weekly");
  await view.find(() => view.doc.body.textContent.includes(out), "exported from chat");
  const original = (await list()).find((r) => r.bundle.manifest.kind === "workflow");
  await send("Create script: Totals | Read rows");
  await view.click("Save in studio");
  await view.find(() => view.doc.body.textContent.includes("Saved Totals."), "script created");
  await send("artifact export Totals");
  const scriptOut = join(backend.root, "studio", ".out", "scripts", "totals");
  await view.find(() => view.doc.body.textContent.includes(scriptOut), "script export receipt");
  const originalScript = (await list()).find((r) => r.bundle.manifest.kind === "script");
  await conversation("Next review");
  await view.field("🛡 Approval", "ask");
  await view.find(
    () =>
      backend.calls.some(
        (c) => c.args.request?.kind === "permission" && c.args.request.mode === "ask",
      ),
    "per-thread permissions",
  );
  await send("상품 목록 보여줘");
  await view.click("Close");
  assert.equal(backend.calls.filter((c) => c.command === "run_artifact_action").length, 0);
  await send("상품 목록 보여줘");
  await view.click("Approve action");
  await view.find(
    () => view.doc.body.textContent.includes("Fixture response"),
    "approved provider response",
  );
  assert.equal(backend.calls.filter((c) => c.command === "run_artifact_action").length, 1);
  await send("제작물 수정 Weekly | Count tasks | Show results");
  await view.click("Save revision");
  await view.find(() => view.doc.body.textContent.includes("Saved revision 2."), "saved revision");
  let current = (await list()).find((r) => r.bundle.manifest.kind === "workflow");
  assert.equal(current.id, original.id);
  assert.deepEqual(current.bundle.manifest.steps, ["Count tasks", "Show results"]);
  assert.deepEqual(JSON.parse(await readFile(join(out, "artifact.json"), "utf8")).steps, [
    "Aggregate totals",
  ]);
  await send("제작물 내보내기 Weekly");
  await view.find(() => view.doc.body.textContent.includes(out), "new export receipt");
  current = JSON.parse(await readFile(join(out, "artifact.json"), "utf8"));
  assert.deepEqual(current.steps, ["Count tasks", "Show results"]);
  await send("제작물 수정 Totals | Count rows | Show total");
  await view.click("Save revision");
  await view.find(
    () => view.doc.querySelector("output")?.textContent.includes("Saved revision 2."),
    "script revision",
  );
  const editedScript = (await list()).find((r) => r.bundle.manifest.kind === "script");
  assert.equal(editedScript.id, originalScript.id);
  assert.deepEqual(editedScript.bundle.manifest.steps, ["Count rows", "Show total"]);
  assert.deepEqual(JSON.parse(await readFile(join(scriptOut, "artifact.json"), "utf8")).steps, [
    "Read rows",
  ]);
  await send("제작물 내보내기 Totals");
  await view.find(() => view.doc.body.textContent.includes(scriptOut), "script exported again");
  assert.deepEqual(JSON.parse(await readFile(join(scriptOut, "artifact.json"), "utf8")).steps, [
    "Count rows",
    "Show total",
  ]);
  assert.equal(backend.calls.filter((c) => c.command === "workspace_run").length, 0);
});

test("service picker registers comment sources, restricts reads to the bound account and gates replies", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const samples = [
    {
      id: "slack",
      name: "Slack",
      target: "C123",
      expected: "Channel review",
      reply: { channel: "C123", thread_ts: "123.4", text: "Reviewed" },
    },
    {
      id: "notion",
      name: "Notion",
      target: "8288c24c-fb91-44bb-a637-c055110f74b5",
      expected: "Page review",
      reply: {
        discussion_id: "8288c24c-fb91-44bb-a637-c055110f74b5",
        rich_text: [{ type: "text", text: { content: "Reviewed" } }],
      },
    },
    {
      id: "figma",
      name: "Figma",
      target: "DesignFile",
      expected: "Design review",
      reply: { fileKey: "DesignFile", comment_id: "c1", message: "Reviewed" },
    },
  ];
  await backend.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "personal",
      organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
      accounts: samples.map((s) => ({
        id: s.id,
        label: s.name,
        owner: "personal",
        scope: ["personal"],
        service: s.id,
      })),
      defaults: [],
    },
  });
  const view = mountDesktop(await buildDesktop(), backend);
  t.after(view.close);
  await view.click("Library");
  for (const sample of samples) {
    await view.field("Service connector", sample.id);
    await view.click(`Connect ${sample.name}`);
    await view.click("Register artifact");
    await view.click("Connector credentials");
    await view.field("Allow service credentials for this origin", sample.id);
    await view.click("Save credential binding");
    await view.button("Connector credentials");
    await view.field("Source ID", sample.target);
    await view.click("Run action");
    await view.find(() => view.doc.body.textContent.includes(sample.expected), sample.expected);
    await view.field("Action", "reply");
    await view.field("Request body (JSON)", JSON.stringify(sample.reply));
    await view.click("Run action");
    await view.click("Approve action");
    await view.find(
      () =>
        [...view.doc.querySelectorAll("output")].some((el) =>
          /reply|new-comment/.test(el.textContent),
        ),
      "reply receipt",
    );
  }
  const calls = (await readFile(join(backend.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    calls.map((c) => [c.method, c.account]),
    samples.flatMap((s) => [
      ["GET", s.id],
      ["POST", s.id],
    ]),
  );
});

test("importing a JSON connector reports invalid fields and registers only the approved valid package", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), backend);
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.find(
    () => view.doc.querySelector('[data-organization="personal"]'),
    "active organization",
  );
  const input = await view.find(() => view.doc.querySelector("input[type=file]"), "import file");
  const definition = {
    schemaVersion: 1,
    packageId: "catalog",
    kind: "connector",
    name: "Catalog",
    version: "1.0.0",
    baseUrl: "https://catalog.example.invalid",
    actions: [{ id: "list", title: "items", operation: "read", path: "/items" }],
  };
  const upload = (value) => {
    const text = JSON.stringify(value);
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [{ size: text.length, text: async () => text }],
    });
    input.dispatchEvent(new view.doc.defaultView.Event("change", { bubbles: true }));
  };
  upload({ ...definition, apiKey: "synthetic" });
  await view.find(
    () => view.doc.querySelector('[role="alert"]')?.textContent.includes("unknown field"),
    "schema error",
  );
  upload(definition);
  await view.click("Close");
  const list = () =>
    backend.invoke("artifact_library", {
      request: { op: "list", context: { organization: "personal" } },
    });
  assert.equal((await list()).length, 0);
  upload(definition);
  await view.click("Register artifact");
  await view.button("Edit original");
  assert.equal((await list())[0].bundle.manifest.packageId, "catalog");
  await view.field("Find artifacts", "missing");
  await view.find(
    () => view.doc.body.textContent.includes("No matching artifacts."),
    "filtered list",
  );
});

test("opens a service web tool in an explicitly selected paired profile of the same organization", async (t) => {
  const backend = await makeWorkspaceHost(t);
  await backend.invoke("write_profile_section", {
    section: "onboarding",
    value: {
      runner: null,
      language: "en",
      guideFinished: false,
      chrome: {
        personal: [
          { id: "default", name: "My Chrome" },
          { id: "research", name: "Research" },
        ],
        team: [{ id: "work", name: "Team Chrome" }],
      },
    },
  });
  const opens = [];
  const view = mountDesktop(await buildDesktop(), {
    invoke: (command, args) => {
      if (command === "chrome_open_url") {
        opens.push(structuredClone(args));
        return Promise.resolve();
      }
      return backend.invoke(command, args);
    },
  });
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.find(() => view.doc.querySelector('[data-organization="personal"]'), "organization");
  await view.click("Connect Google Calendar");
  await view.click("Register artifact");
  await view.click("Open web tool");
  assert.equal(opens.length, 0);
  const chooser = await view.field("Chrome profile", "research");
  assert.deepEqual(
    [...chooser.options].map((x) => x.value),
    ["", "default", "research"],
  );
  await view.click("Open in selected profile");
  await view.find(() => opens.length > 0, "selected profile launch");
  assert.deepEqual(opens, [
    { organizationId: "personal", profileId: "research", url: "https://calendar.google.com/" },
  ]);
});

test("Telegram registration keeps login material native, allows chosen chats only and collects unread through the bound account", async (t) => {
  const host = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.find(
    () => view.doc.querySelector('[data-organization="personal"]'),
    "active organization",
  );
  await view.field("Service connector", "telegram");
  await view.click("Connect Telegram");
  await view.click("Register artifact");
  await view.field("Telegram account name", "Redacted account");
  await view.field("Telegram API ID", "1234");
  await view.field("Telegram API hash", "a".repeat(32));
  await view.field("Phone number", "+15555555555");
  await view.click("Request verification code");
  await view.field("Verification code", "12345");
  await view.click("Continue sign-in");
  await view.field("Telegram password", "fixtureOnly");
  await view.click("Continue sign-in");
  await view.find(() => view.doc.body.textContent.includes("Build channel"), "allowed chat picker");
  const box = [...view.doc.querySelectorAll("label")].find((l) =>
    l.textContent.includes("Build channel"),
  ).control;
  box.click();
  await view.click("Save Telegram connection");
  await view.find(
    () => view.doc.body.textContent.includes("Telegram account connected."),
    "account receipt",
  );
  const settings = await host.invoke("read_profile_section", { section: "organizations" });
  assert.equal(settings.accounts[0].service, "telegram");
  assert.equal(JSON.stringify(settings).includes("native-only"), false);
  await view.field("Source ID", "channel:7");
  await view.click("Run action");
  await view.find(
    () => view.doc.body.textContent.includes("Unread build notice"),
    "selected chat receipt",
  );
  await view.field("Source ID", "channel:8");
  await view.click("Run action");
  await view.find(
    () => view.doc.body.textContent.includes("outside the Telegram account"),
    "scope rejection",
  );
  assert.equal(view.doc.body.textContent.includes("native-only"), false);
  const connector = settings.connectorBindings[0].connectorId;
  await view.click("Inbox");
  await view.field("Inbox organization", "personal");
  await view.click("Manage sources");
  await view.find(
    () => [...view.doc.querySelectorAll("option")].some((o) => o.value === connector),
    "authorized Telegram connector",
  );
  await view.field("Connector", connector);
  await view.field("Channel, page or file ID", "channel:7");
  await view.click("Register source");
  await view.click("Sync · Telegram");
  await view.find(
    () =>
      [...view.doc.querySelectorAll('[data-slot="card"]')].some((n) =>
        n.textContent.includes("Unread build notice"),
      ),
    "unread Telegram in Inbox",
  );
  assert.ok(![...view.doc.querySelectorAll("button")].some((b) => b.textContent === "Reply"));
});

test("lists runner MCP servers, displays only connection metadata and opens the verified Figma sign-in", async (t) => {
  const host = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Library");
  await view.click("Runner MCP servers");
  await view.click("Refresh MCP connections");
  await view.find(
    () => view.doc.body.textContent.includes("notes · login required"),
    "registered MCP service",
  );
  assert.equal(view.doc.body.textContent.includes("fixture-credential"), false);
  await view.field("MCP runner", "claude");
  await view.click("Refresh MCP connections");
  await view.click("Check notes status");
  await view.find(
    () => view.doc.body.textContent.includes("notes · login required"),
    "Claude server OAuth required",
  );
  assert.equal(view.doc.body.textContent.includes("never-spawn"), false);
  await view.click("Sign in to notes");
  await view.find(
    () => view.doc.body.textContent.includes("notes · connected"),
    "Claude OAuth completed",
  );
  await view.field("MCP runner", "codex");
  await view.click("Refresh MCP connections");
  await view.find(
    () => view.doc.body.textContent.includes("authenticated"),
    "generic OAuth status",
  );
  await view.field("Organization", "personal");
  await view.find(() => view.doc.querySelector('[data-organization="personal"]'), "active org");
  await view.field("Service connector", "figma");
  await view.click("Connect Figma");
  await view.click("Register artifact");
  await view.click("Check Figma MCP status");
  await view.find(
    () => view.doc.body.textContent.includes("figma · missing"),
    "missing Figma status",
  );
  await view.click("Connect Figma MCP");
  await view.find(
    () => view.doc.body.textContent.includes("figma · authenticated"),
    "Figma OAuth completed",
  );
  assert.equal(
    host.calls.filter(
      (c) => c.command === "mcp_connections" && c.args.operation.kind === "figmaLogin",
    ).length,
    1,
  );
});

test("saves and runs ordered connector tools from a script after review without using a model", async (t) => {
  const host = await makeWorkspaceHost(t);
  const context = { organization: "personal" };
  const save = (manifest) =>
    host.invoke("artifact_library", {
      request: {
        op: "create",
        context,
        requestId: crypto.randomUUID(),
        bundle: {
          manifest: {
            schemaVersion: 1,
            packageId: crypto.randomUUID(),
            version: "1.0.0",
            ...manifest,
          },
          files: {},
        },
      },
    });
  const connector = await save({
    name: "Catalog",
    kind: "connector",
    baseUrl: "https://catalog.example.invalid",
    actions: [
      { id: "products", title: "List products", operation: "read", path: "/products" },
      { id: "publish", title: "Publish summary", operation: "create", path: "/summary" },
    ],
  });
  const script = await save({
    name: "Weekly catalog",
    kind: "script",
    steps: ["Read catalog", "Publish summary"],
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.click("Weekly catalog · script · Studio · v1.0.0");
  await view.click("Edit tool sequence");
  await view.field("Connector for step 1", connector.id);
  await view.field("Action for step 1", "products");
  await view.field("Connector for step 2", connector.id);
  await view.field("Action for step 2", "publish");
  await view.field("Input name for step 2", "summary");
  await view.click("Save tool sequence");
  await view.find(() => view.doc.body.textContent.includes("Saved tool sequence"), "saved");
  await view.field("Script inputs", JSON.stringify({ summary: { text: "Weekly items" } }));
  await view.click("Review script run");
  await view.find(
    () => view.doc.body.textContent.includes("https://catalog.example.invalid/summary"),
    "resolved write preview",
  );
  assert.equal(
    host.calls.filter((c) => c.command === "artifact_script" && c.args.request.op === "run").length,
    0,
  );
  await view.click("Run reviewed steps");
  await view.find(
    () => view.doc.body.textContent.includes("Completed 2 of 2 steps"),
    "script completed",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
  const calls = (await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "POST"],
  );
  const last = host.calls.find(
    (c) => c.command === "artifact_script" && c.args.request.op === "run",
  );
  assert.equal(last.args.request.id, script.id);
  await assert.rejects(host.invoke(last.command, last.args), /already attempted/);
});
test("Mixpanel query and export use separate approved service origins and read results", async (t) => {
  const host = await makeWorkspaceHost(t);
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Library");
  await view.field("Organization", "personal");
  await view.find(() => view.doc.querySelector('[data-organization="personal"]'), "organization");
  for (const [service, name] of [
    ["mixpanel", "Mixpanel"],
    ["mixpanelExport", "Mixpanel export"],
  ]) {
    await view.field("Service connector", service);
    await view.click(`Connect ${name}`);
    await view.click("Register artifact");
    await view.field("Mixpanel service username", "reports");
    await view.field("Mixpanel service secret", "synthetic-password");
    await view.click("Save Mixpanel connection");
    await view.find(
      () => view.doc.body.textContent.includes("Connected Mixpanel service account."),
      "saved",
    );
    await view.field("Mixpanel project ID", "42");
    if (service === "mixpanel") {
      await view.click("Run action");
      await view.find(() => view.doc.body.textContent.includes("Signup completed"), "event names");
      await view.field("Action", "segmentation");
    } else await view.field("Action", "export");
    await view.field("Mixpanel start date", "2026-12-01");
    await view.field("Mixpanel end date", "2026-12-03");
    await view.field("Mixpanel event", "Signup completed");
    await view.click("Run action");
    await view.find(
      () =>
        view.doc.body.textContent.includes(
          service === "mixpanel" ? "segment points" : "Exported event",
        ),
      "analytics data",
    );
  }
  const calls = (await readFile(join(host.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    calls.map((c) => new URL(c.url).host),
    ["mixpanel.com", "mixpanel.com", "data.mixpanel.com"],
  );
  assert.ok(
    calls.every(
      (c) => c.method === "GET" && new URL(c.url).searchParams.get("project_id") === "42",
    ),
  );
  const directory = await host.invoke("read_profile_section", { section: "organizations" });
  assert.ok(!JSON.stringify(directory).includes("synthetic-password"));
});
