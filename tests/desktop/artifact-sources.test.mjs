import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("AC-43 AC-46 market installations retain source, ID, folder and separate executable revisions across restart", async (t) => {
  const h = await makeWorkspaceHost(t);
  const code = await buildDesktop();
  const context = { organization: "personal" };
  const pkg = "catalog-report";
  const bundle = (version, path) => ({
    schemaVersion: 1,
    packageId: pkg,
    name: "Report",
    kind: "connector",
    baseUrl: "https://catalog.example.invalid",
    version,
    actions: [{ id: "list", title: "List entries", path, operation: "read" }],
  });
  const list = () => h.invoke("artifact_library", { request: { op: "list", context } });
  const author = await h.invoke("artifact_library", {
    request: {
      op: "create",
      context,
      bundle: { manifest: bundle("1.0.0", "/authored"), files: {} },
      requestId: crypto.randomUUID(),
    },
  });
  async function release(market, version, path) {
    const repo = join(h.root, `fixture-market-${market}`);
    await mkdir(repo, { recursive: true });
    const git = (...args) =>
      execFileSync(
        "/usr/bin/git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgSign=false",
          ...args,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
        },
      );
    git("init", "-q", "--template=");
    await writeFile(join(repo, "artifact.json"), JSON.stringify(bundle(version, path)));
    git("add", "artifact.json");
    git("commit", "-qm", version);
    await writeFile(
      join(h.root, `fixture-catalog-${market}.json`),
      JSON.stringify({
        schemaVersion: 1,
        name: `Market ${market}`,
        packages: [
          {
            packageId: pkg,
            name: "Report",
            repository: `https://market-${market}.example.invalid/repo.git`,
            commit: git("rev-parse", "HEAD").trim(),
          },
        ],
      }),
    );
  }
  const catalog = (m) => `https://market-${m}.example.invalid/catalog.json`;
  await release("a", "1.0.0", "/a/v1");
  await release("b", "1.0.0", "/b/v1");
  const v = mountDesktop(code, h);
  t.after(v.close);
  await v.click("Library");
  await v.field("Organization", "personal");
  await v.find(() => v.doc.querySelector('[data-organization="personal"]'), "organization");
  for (const m of ["a", "b"]) {
    await v.field("Marketplace catalog", catalog(m));
    await v.click("Open marketplace");
    await v.click("Preview Report");
    await v.click("Install package");
    await v.find(() => v.doc.body.textContent.includes(`market:${catalog(m)}`), "installed source");
  }
  const [left, right] = await Promise.all(
    ["a", "b"].map(async (m) => (await list()).find((r) => r.origin === `market:${catalog(m)}`)),
  );
  assert.notEqual(left.id, right.id);
  assert.notEqual(left.folder, right.folder);
  v.close();
  await release("a", "1.2.0", "/a/v2");
  const second = mountDesktop(code, h);
  t.after(second.close);
  await second.click("Library");
  await second.click(`Report · connector · market:${catalog("a")} · v1.0.0`);
  await second.click("Check package update");
  await second.click("Install package");
  await second.find(() => second.doc.body.textContent.includes("v1.2.0"), "updated A");
  for (const [record, version, path] of [
    [left, "1.2.0", "/a/v2"],
    [right, "1.0.0", "/b/v1"],
  ]) {
    const entry = (await list()).find((r) => r.id === record.id);
    assert.equal(entry.folder, record.folder);
    assert.equal(
      JSON.parse(await readFile(join(h.root, "connectors", entry.folder, "artifact.json"), "utf8"))
        .version,
      version,
    );
    await second.click(`Report · connector · ${record.origin} · v${version}`);
    await second.click("Run action");
    await second.find(
      () => second.doc.body.textContent.includes("Fixture response"),
      "executed selected install",
    );
    await second.find(
      () => h.calls.some((c) => c.command === "run_artifact_action" && c.args.call.id === entry.id),
      "called via selected ID",
    );
    assert.equal(entry.bundle.manifest.actions[0].path, path);
  }
  const local = (await list()).find((row) => row.id === author.id);
  assert.equal(local.bundle.manifest.actions[0].path, "/authored");
});

test("AC-48 scoped project chat edits the selected organization's original, rejects inaccessible ID", async (t) => {
  const h = await makeWorkspaceHost(t);
  await h.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "work",
      organizations: [
        { id: "work", name: "Work", color: "#456456" },
        { id: "personal", name: "Personal", color: "#ffa100" },
      ],
      accounts: [],
      defaults: [],
    },
  });
  const org = { organization: "personal" };
  const call = (request) => h.invoke("artifact_library", { request });
  const paths = {};
  for (const name of ["Marketing", "Other"]) {
    const path = join(h.root, name);
    await mkdir(path);
    const { id } = await h.invoke("workspace_mutate", {
      request: { kind: "connectProject", org: "work", path },
    });
    paths[name] = id;
    await h.invoke("workspace_mutate", {
      request: { kind: "newThread", space: id, title: `${name} report` },
    });
  }
  const save = (ctx) =>
    call({
      op: "create",
      requestId: crypto.randomUUID(),
      context: ctx,
      bundle: {
        manifest: {
          schemaVersion: 1,
          name: "Report",
          packageId: crypto.randomUUID(),
          version: "1.0.0",
          kind: "workflow",
          steps: ["Totals"],
        },
        files: {},
      },
    });
  const personal = await save(org);
  const own = await save({ organization: "work" });
  await call({
    op: "share",
    id: personal.id,
    revision: personal.revision,
    context: org,
    grants: [{ organization: "work", project: paths.Marketing }],
  });
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  await v.click("Workspace");
  await v.click("Marketing");
  await v.click("Marketing report");
  const send = async (m) => {
    await v.field("Message", m);
    await v.click("Send");
  };
  await send("artifact edit @personal Report | Totals | Revenue");
  await v.click("Save revision");
  await v.find(
    () => v.doc.body.textContent.includes("Saved revision"),
    "personal original updated",
  );
  await send("artifact run @personal Report");
  await v.click("Run workflow");
  await v.find(
    () =>
      h.calls.some((c) => c.command === "workspace_run" && c.args.request.text.includes("Revenue")),
    "selected updated owner workflow",
  );
  const ours = await call({ op: "get", id: own.id, context: { organization: "work" } });
  assert.deepEqual(ours.bundle.manifest.steps, ["Totals"]);
  for (const ctx of [org, { organization: "work", project: paths.Marketing }])
    assert.deepEqual(
      (await call({ op: "get", id: personal.id, context: ctx })).bundle.manifest.steps,
      ["Totals", "Revenue"],
    );
  await v.click("Other");
  await v.click("Other report");
  await send(`artifact edit ${personal.id} | Unauthorized`);
  await v.find(
    () => v.doc.body.textContent.includes("No matching artifact is available here."),
    "denied",
  );
  assert.equal((await call({ op: "list", context: org })).length, 1);
  assert.deepEqual(
    (await call({ op: "get", id: personal.id, context: org })).bundle.manifest.steps,
    ["Totals", "Revenue"],
  );
});

test("AC-45 a scheduled workflow follows the same renamed source across projects and ignores an independently edited copy", async (t) => {
  const h = await makeWorkspaceHost(t);
  const call = (request) => h.invoke("artifact_library", { request });
  const ctx = { organization: "personal" };
  await h.invoke("write_profile_section", {
    section: "organizations",
    value: {
      current: "personal",
      organizations: [
        { id: "personal", name: "Personal", color: "#446655" },
        { id: "work", name: "Work", color: "#99aabb" },
      ],
      accounts: [],
      defaults: [],
    },
  });
  const projects = [];
  for (const [name, org] of [
    ["Home", "personal"],
    ["Office", "work"],
  ]) {
    const path = join(h.root, name);
    await mkdir(path);
    projects.push(
      (await h.invoke("workspace_mutate", { request: { kind: "connectProject", path, org } })).id,
    );
  }
  const manifest = {
    schemaVersion: 1,
    version: "1.0.0",
    kind: "workflow",
    name: "Monday report",
    packageId: "monday-report",
    steps: ["Compile ledger"],
  };
  const record = await call({
    op: "create",
    requestId: crypto.randomUUID(),
    bundle: { manifest, files: {} },
    context: ctx,
  });
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  await v.click("Library");
  await v.field("Project scope", projects[0]);
  await v.click("Monday report · workflow · Studio · v1.0.0");
  await v.click("Schedule this artifact");
  await v.find(
    () => [...v.doc.querySelectorAll("input")].some((i) => i.value === record.id),
    "same artifact ID prefilled in routine",
  );
  await v.find(
    () => [...v.doc.querySelectorAll("select")].some((o) => o.value === projects[0]),
    "scheduled project selected",
  );
  await v.field("Routine name", "Test Monday");
  await v.field("Instructions", "Run the reviewed workflow");
  await v.field("Scheduled time", "2032-01-12T14:00");
  await v.click("Save routine");
  await v.find(() => v.doc.body.textContent.includes("Test Monday"), "saved routine");
  const routines = () =>
    h.invoke("routines_control", { organization: "personal", action: { kind: "list" } });
  const [scheduled] = await routines();
  assert.equal(scheduled.spec.artifactRef.id, record.id);
  assert.equal(scheduled.spec.artifactRef.project, projects[0]);
  const renamed = await call({
    op: "edit",
    id: record.id,
    revision: record.revision,
    bundle: { manifest: { ...manifest, name: "Renamed report" }, files: {} },
    context: ctx,
  });
  const work = { organization: "work", project: projects[1] };
  const shared = await call({
    op: "share",
    id: renamed.id,
    revision: renamed.revision,
    grants: [work],
    context: ctx,
  });
  const copied = await call({
    op: "copy",
    id: record.id,
    requestId: crypto.randomUUID(),
    context: ctx,
  });
  copied.bundle.manifest.steps = ["Copy only"];
  await call({
    op: "edit",
    id: copied.id,
    revision: copied.revision,
    bundle: copied.bundle,
    context: ctx,
  });
  for (const context of [{ organization: "personal", project: projects[0] }, work])
    assert.equal((await call({ op: "get", id: record.id, context })).id, shared.id);
  assert.notEqual(copied.id, record.id);
  assert.equal(await h.invoke("fixture_routine_tick", { at: scheduled.nextAt }), true);
  const [outcome] = await routines();
  const messages = await h.invoke("workspace_query", {
    request: { kind: "messages", id: outcome.last.thread },
  });
  const result = messages.find((m) => m.role === "assistant");
  assert.match(result.text, /Renamed report/);
  assert.match(result.text, /Compile ledger/);
  assert.doesNotMatch(result.text, /Copy only/);
});

test("AC-47 same-name workflow defaults to work, explicit shared workflow uses the work account, revoked schedule stops", async (t) => {
  const h = await makeWorkspaceHost(t);
  const call = (request) => h.invoke("artifact_library", { request });
  const dirs = {};
  const settings = {
    current: "work",
    organizations: ["personal", "work"].map((id) => ({ id, name: id, color: "#456789" })),
    accounts: ["personal", "work"].map((id) => ({
      id: `${id}-key`,
      label: `${id} key`,
      owner: id,
      scope: [id],
      service: "report",
    })),
    defaults: [],
    connectorBindings: [],
  };
  await h.invoke("write_profile_section", { section: "organizations", value: settings });
  for (const n of ["Marketing", "Sales"]) {
    const path = join(h.root, n);
    await mkdir(path);
    dirs[n] = (
      await h.invoke("workspace_mutate", { request: { kind: "connectProject", org: "work", path } })
    ).id;
    await h.invoke("workspace_mutate", {
      request: { kind: "newThread", space: dirs[n], title: `${n} report` },
    });
  }
  const target = { organization: "work", project: dirs.Marketing };
  const own = { organization: "personal" };
  const seed = (org, name, kind, extra) =>
    call({
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: org },
      bundle: {
        manifest: {
          schemaVersion: 1,
          version: "1.0.0",
          packageId: crypto.randomUUID(),
          name,
          kind,
          ...extra,
        },
        files: {},
      },
    });
  const connector = await seed("personal", "Reporting", "connector", {
    baseUrl: "https://catalog.example.invalid",
    requiresAuth: true,
    actions: [{ id: "list", title: "Read work report", path: "/reports", operation: "read" }],
  });
  const shared = await call({
    op: "share",
    id: connector.id,
    revision: 1,
    context: own,
    grants: [target],
  });
  for (const org of ["personal", "work"])
    settings.connectorBindings.push({
      connectorId: connector.id,
      organization: org,
      origin: "https://catalog.example.invalid",
      service: "report",
      keyId: `${org}-key`,
    });
  await h.invoke("write_profile_section", { section: "organizations", value: settings });
  const step = { connector: connector.id, revision: shared.revision, action: "list" };
  const p = await seed("personal", "Report", "workflow", {
    steps: ["Personal report"],
    calls: [step],
  });
  const w = await seed("work", "Report", "workflow", { steps: ["Company report"], calls: [step] });
  const grant = await call({ op: "share", id: p.id, revision: 1, context: own, grants: [target] });
  for (const a of [p, w]) {
    const out = await call({ op: "export", id: a.id, context: { organization: a.owner } });
    assert.equal(
      JSON.parse(await readFile(join(out, "artifact.json"), "utf8")).packageId,
      a.bundle.manifest.packageId,
    );
  }
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  await v.click("Workspace");
  await v.click("Marketing");
  await v.click("Marketing report");
  const send = async (s) => {
    await v.field("Message", s);
    await v.click("Send");
  };
  await send("artifact run Report");
  await v.click("Run reviewed steps");
  await v.find(() => v.doc.body.textContent.includes("Completed 1 of 1 steps"), "work run");
  await send("artifact run @personal Report");
  await v.click("Run reviewed steps");
  await v.find(
    () =>
      h.calls.filter((c) => c.command === "artifact_script" && c.args.request.op === "run")
        .length === 2,
    "selected shared run",
  );
  const runs = h.calls.filter(
    (c) => c.command === "artifact_script" && c.args.request.op === "run",
  );
  assert.deepEqual(
    runs.map((c) => c.args.request.id),
    [w.id, p.id],
  );
  const calls = () => readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8");
  await call({ op: "get", id: p.id, context: target });
  const before = await calls();
  assert.equal(before.trim().split("\n").length, 2);
  assert.ok(
    before
      .trim()
      .split("\n")
      .map(JSON.parse)
      .every((c) => c.account === "work-key"),
  );
  assert.deepEqual(
    (await call({ op: "list", context: { organization: "work", project: dirs.Sales } })).map(
      (a) => a.id,
    ),
    [w.id],
  );
  await send("artifact list Report");
  await v.button("Report · Studio · work");
  await v.click("Report · Studio · personal");
  await v.click("Schedule this artifact");
  await v.find(
    () => [...v.doc.querySelectorAll("input")].some((el) => el.value === p.id),
    "shared routine reference",
  );
  await v.field("Routine name", "Weekly aggregate");
  await v.field("Instructions", "Run scoped report");
  await v.field("Scheduled time", "2032-01-01T12:00");
  await v.click("Save routine");
  const routines = () =>
    h.invoke("routines_control", { organization: "work", action: { kind: "list" } });
  await v.find(
    () =>
      v.doc.body.textContent.includes("Weekly aggregate") &&
      v.doc.querySelector("ul")?.textContent !== undefined,
    "saved routine",
  );
  const [scheduled] = await routines();
  await call({ op: "share", id: p.id, revision: grant.revision, context: own, grants: [] });
  assert.equal(await h.invoke("fixture_routine_tick", { at: scheduled.nextAt }), true);
  const [completed] = await routines();
  assert.equal(completed.last.status, "failed");
  assert.match(completed.last.detail, /scope/i);
  assert.equal(await calls(), before);
});

test("AC-49 installed add-on shares its panel across projects but spends only the allowed organization's account", async (t) => {
  const h = await makeWorkspaceHost(t);
  const call = (request) => h.invoke("artifact_library", { request });
  const settings = {
    current: null,
    organizations: ["work", "personal", "publisher"].map((id) => ({
      id,
      name: id,
      color: "#456789",
    })),
    accounts: [
      { id: "company-key", label: "Company", scope: ["work"], owner: "work", service: "ledger" },
    ],
    defaults: [],
    connectorBindings: [],
  };
  await h.invoke("write_profile_section", { section: "organizations", value: settings });
  const ids = {};
  for (const [name, org] of [
    ["Marketing", "work"],
    ["Home", "personal"],
  ]) {
    const path = join(h.root, name);
    await mkdir(path);
    ids[name] = (
      await h.invoke("workspace_mutate", { request: { kind: "connectProject", org, path } })
    ).id;
  }
  const owner = { organization: "publisher" };
  const bundle = {
    files: {},
    manifest: {
      schemaVersion: 1,
      kind: "connector",
      version: "1.0.0",
      name: "Report",
      packageId: "report",
      requiresAuth: true,
      baseUrl: "https://catalog.example.invalid",
      actions: [{ id: "read", title: "Get report", operation: "read", path: "/data" }],
    },
  };
  const c = await call({ op: "create", context: owner, requestId: crypto.randomUUID(), bundle });
  const granted = await call({
    op: "share",
    context: owner,
    id: c.id,
    revision: c.revision,
    grants: [{ organization: "work", project: ids.Marketing }],
  });
  settings.connectorBindings = [
    {
      connectorId: c.id,
      organization: "work",
      service: "ledger",
      keyId: "company-key",
      origin: bundle.manifest.baseUrl,
    },
  ];
  await h.invoke("write_profile_section", { section: "organizations", value: settings });
  await call({
    op: "install",
    context: null,
    origin: "local:charts",
    bundle: {
      manifest: {
        schemaVersion: 1,
        kind: "addon",
        version: "1.0.0",
        packageId: "charts",
        name: "Charts",
        panels: [{ id: "chart", title: "Chart report", entry: "views/chart.json" }],
        headers: [],
        scripts: ["scripts/read.json"],
      },
      files: {
        "views/chart.json": { type: "list", items: ["Company report"] },
        "scripts/read.json": {
          type: "steps",
          steps: ["Use reporting account"],
          calls: [{ connector: c.id, revision: granted.revision, action: "read" }],
        },
      },
    },
  });
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  await v.click("Workspace");
  await v.click("Marketing");
  await v.click("Chart report");
  await v.click("Review script run");
  await v.click("Run reviewed steps");
  await v.find(() => v.doc.body.textContent.includes("Completed 1 of 1 steps"), "authorized call");
  await v.click("Home");
  await v.click("Review script run");
  await v.find(() => v.doc.body.textContent.includes("outside this scope"), "personal denial");
  const lines = (await readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(
    lines.map((l) => l.account),
    ["company-key"],
  );
  assert.ok(v.doc.querySelector('iframe[title="Chart report"]'));
});

test("AC-51 bot and project conversations classify CRUD and require their own write confirmations", async (t) => {
  const h = await makeWorkspaceHost(t);
  const org = "personal";
  const ctx = { organization: org };
  await h.invoke("write_profile_section", {
    section: "organizations",
    value: {
      organizations: [{ id: org, name: "Personal", color: "#456456" }],
      current: org,
      accounts: [],
      defaults: [],
    },
  });
  const path = join(h.root, "Reports");
  await mkdir(path);
  for (const [title, request] of [
    ["Bot delivery", { kind: "newBot", org, name: "Reporter" }],
    ["Project delivery", { kind: "connectProject", org, path }],
  ]) {
    const { id } = await h.invoke("workspace_mutate", { request });
    await h.invoke("workspace_mutate", { request: { kind: "newThread", space: id, title } });
  }
  const view = mountDesktop(await buildDesktop(), h);
  t.after(view.close);
  await view.click("Library");
  await view.click("Create definition");
  const definition = {
    schemaVersion: 1,
    name: "Delivery",
    kind: "connector",
    version: "1.0.0",
    packageId: "delivery",
    baseUrl: "https://mail.example.invalid",
    actions: ["create", "read", "update", "delete"].map((operation) => ({
      id: operation,
      title: `${operation} delivery`,
      operation,
      path: "/deliveries",
    })),
  };
  await view.field("Package definition", JSON.stringify({ manifest: definition, files: {} }));
  await view.click("Validate and preview");
  await view.button("Register artifact");
  for (const op of ["create", "read", "update", "delete"])
    assert.ok(view.doc.body.textContent.includes(`${op} delivery · ${op}`));
  await view.click("Register artifact");
  assert.equal(
    (await h.invoke("artifact_library", { request: { op: "list", context: ctx } })).length,
    1,
  );
  await view.click("Workspace");
  await view.click("Reporter");
  await view.click("Bot delivery");
  const send = async () => {
    await view.field(
      "Message",
      'connector run Delivery | create | {"recipient":"Team","message":"Weekly report"}',
    );
    await view.click("Send");
    await view.button("Approve action");
  };
  const transports = async () => {
    try {
      return (await readFile(join(h.root, "fixture-connector-calls.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map(JSON.parse);
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  };
  await send();
  assert.deepEqual(await transports(), []);
  await view.click("Close");
  assert.deepEqual(await transports(), []);
  await send();
  await view.click("Approve action");
  await view.find(() => view.doc.body.textContent.includes("Fixture response"), "bot sent");
  assert.equal((await transports()).length, 1);
  await view.click("Reports");
  await view.click("Project delivery");
  await view.field("🛡 Approval", "ask");
  await send();
  assert.equal((await transports()).length, 1);
  await view.click("Approve action");
  await view.find(() => view.doc.body.textContent.includes("Fixture response"), "project sent");
  assert.deepEqual(
    (await transports()).map((c) => c.method),
    ["POST", "POST"],
  );
});
