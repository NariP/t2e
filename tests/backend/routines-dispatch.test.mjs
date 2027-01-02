import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { FIXED_NOW, hostClock, makeWorkspaceHost } from "../desktop/fixture-host.mjs";

const options = { runner: "codex", model: "" };
const local = (text) => new Date(text).getTime() / 1000;
const control = (h, organization, action) => h.invoke("routines_control", { organization, action });
const save = (h, organization, spec, id = null) =>
  control(h, organization, {
    kind: "save",
    id,
    spec: { thread: null, artifactRef: null, options, ...spec },
    enabled: true,
  });

test("a saved calendar routine keeps its conversation and repeat, pauses, and accepts a dependent routine", async (t) => {
  const h = await makeWorkspaceHost(t, hostClock(FIXED_NOW));
  const org = "personal";
  const mutate = (request) => h.invoke("workspace_mutate", { request });
  const path = await mkdtemp(join(h.root, "work-"));
  const { id: project } = await mutate({ kind: "connectProject", org, path });
  const { id: thread } = await mutate({
    kind: "newThread",
    space: project,
    title: "Report history",
  });
  const at = local("2030-04-02T09:00");
  const [first] = await save(h, org, {
    name: "Daily report",
    project,
    thread,
    prompt: "Draft report",
    trigger: { kind: "clock", at, repeat: "weekdays" },
  });
  assert.equal(first.enabled, true);
  assert.equal(first.nextAt, at);
  assert.equal(first.last, null);
  const [paused] = await control(h, org, { kind: "toggle", id: first.id, enabled: false });
  assert.equal(paused.enabled, false);
  assert.equal(paused.spec.sessionId, thread);
  assert.equal(paused.spec.trigger.repeat, "weekdays");
  const rows = await save(h, org, {
    name: "Publish",
    project,
    prompt: "Review report",
    trigger: { kind: "after", parent: first.id, on: "always" },
  });
  assert.equal(rows.length, 2);
  const dependent = rows.find((row) => row.id !== first.id);
  assert.deepEqual(dependent.spec.trigger, { kind: "after", parent: first.id, on: "always" });
  assert.equal(rows.find((row) => row.id === first.id).enabled, false);
  assert.deepEqual(await control(h, "work", { kind: "list" }), []);
});

test("scheduled routines deliver once to the selected thread and run the eligible successor", async (t) => {
  const h = await makeWorkspaceHost(t, hostClock(FIXED_NOW));
  const org = "personal";
  const cmd = (kind, request) => h.invoke(kind, { request });
  const path = await mkdtemp(join(h.root, "reports-"));
  const { id: project } = await cmd("workspace_mutate", { kind: "connectProject", org, path });
  const { id: thread } = await cmd("workspace_mutate", {
    kind: "newThread",
    space: project,
    title: "Report history",
  });
  const rows = () => control(h, org, { kind: "list" });
  await save(h, org, {
    name: "Prepare review",
    project,
    thread,
    prompt: "Prepare the report",
    trigger: { kind: "clock", at: local("2030-04-03T09:00"), repeat: "weekly" },
  });
  const [parent] = await rows();
  await save(h, org, {
    name: "File review",
    project,
    thread,
    prompt: "File the finished report",
    trigger: { kind: "after", parent: parent.id, on: "success" },
  });
  const tick = () => h.invoke("fixture_routine_tick", { at: parent.nextAt });
  assert.equal(await tick(), true);
  assert.equal(await tick(), true);
  assert.equal(await tick(), false);
  const results = await rows();
  assert.equal(results.length, 2);
  assert.ok(results.every((row) => row.last.state === "succeeded"));
  const next = results.find((r) => r.id === parent.id).nextAt;
  assert.ok(next > parent.nextAt);
  const history = await cmd("workspace_query", { kind: "messages", id: thread, before: null });
  const replies = history.filter((row) => row.role === "assistant");
  assert.equal(replies.length, 2);
  assert.ok(
    replies.some((row) => row.text.includes("Scheduled workflow result: File the finished report")),
  );
});

test("AC-45 a scheduled workflow follows the same renamed source across projects and ignores an independently edited copy", async (t) => {
  const h = await makeWorkspaceHost(t, hostClock(FIXED_NOW));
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
  await save(h, "personal", {
    name: "Test Monday",
    project: projects[0],
    prompt: "Run the reviewed workflow",
    trigger: { kind: "clock", at: local("2032-01-12T14:00"), repeat: "once" },
    artifactRef: { id: record.id, organization: "personal", project: projects[0] },
  });
  const routines = () => control(h, "personal", { kind: "list" });
  const [scheduled] = await routines();
  assert.equal(scheduled.spec.name, "Test Monday");
  assert.equal(scheduled.spec.artifactRef.id, record.id);
  assert.equal(scheduled.spec.artifactRef.projectId, projects[0]);
  assert.equal(scheduled.spec.artifactRef.org, "personal");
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
    request: { kind: "messages", id: outcome.last.sessionId },
  });
  const result = messages.find((m) => m.role === "assistant");
  assert.match(result.text, /Renamed report/);
  assert.match(result.text, /Compile ledger/);
  assert.doesNotMatch(result.text, /Copy only/);
});

test("AC-47 a shared workflow run spends the work account, stays out of ungranted projects, and its revoked schedule stops", async (t) => {
  const h = await makeWorkspaceHost(t, hostClock(FIXED_NOW));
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
  for (const item of [w, p]) {
    const current = await call({ op: "get", id: item.id, context: target });
    const args = {
      id: current.id,
      revision: current.revision,
      context: target,
      inputs: {},
      accounts: { [connector.id]: "work-key" },
    };
    const { ticket, runId } = await h.invoke("artifact_script", {
      request: { op: "review", ...args },
    });
    const receipt = await h.invoke("artifact_script", {
      request: { op: "run", ...args, ticket, runId },
    });
    assert.equal(receipt.completed, 1);
    assert.equal(receipt.total, 1);
  }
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
  await save(h, "work", {
    name: "Weekly aggregate",
    project: dirs.Marketing,
    prompt: "Run scoped report",
    trigger: { kind: "clock", at: local("2032-01-01T12:00"), repeat: "once" },
    artifactRef: { id: p.id, organization: "work", project: dirs.Marketing },
  });
  const routines = () => control(h, "work", { kind: "list" });
  const [scheduled] = await routines();
  assert.equal(scheduled.spec.name, "Weekly aggregate");
  await call({ op: "share", id: p.id, revision: grant.revision, context: own, grants: [] });
  assert.equal(await h.invoke("fixture_routine_tick", { at: scheduled.nextAt }), true);
  const [completed] = await routines();
  assert.equal(completed.last.state, "failed");
  assert.match(completed.last.detail, /scope/i);
  assert.equal(await calls(), before);
});
