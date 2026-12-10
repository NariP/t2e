import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("approved bot flow automatically reviews a design, waits for user and decision, records branch progress and saves the template", async (t) => {
  const host = await makeWorkspaceHost(t);
  const act = (request) => host.invoke("workspace_mutate", { request });
  const org = "personal";
  const path = join(host.root, "Design project");
  await mkdir(path);
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: {
      organizations: [{ id: org, name: "Personal", color: "#446655" }],
      accounts: [],
      defaults: [],
      current: org,
    },
  });
  const project = (await act({ kind: "connectProject", org, path })).id;
  const bot = (await act({ kind: "newBot", org, name: "Planner" })).id;
  const { id: thread } = await act({ kind: "newThread", space: bot, title: "Design handoff" });
  const v = mountDesktop(await buildDesktop(), host);
  t.after(v.close);
  await v.click("Workspace");
  await v.click("Planner");
  await v.click("Design handoff");
  await v.field("Message", "/flow");
  await v.click("Send");
  await v.field("Flow title", "Report pipeline");
  await v.field(
    "Flow steps",
    JSON.stringify([
      { kind: "design", title: "Design report", project, branch: "reports/design" },
      { kind: "user", title: "Read design" },
      { kind: "work", title: "Implement report", project, branch: "reports/build" },
    ]),
  );
  await v.click("Propose flow");
  await v.find(() => v.doc.body.textContent.includes("Review design"), "automatic review in plan");
  const list = () => host.invoke("bot_flow", { thread, action: { op: "list" } });
  let flow = (await list()).flows[0];
  assert.equal(flow.state, "draft");
  assert.equal(flow.steps.filter((s) => s.child).length, 0);
  await v.click("Approve flow");
  await v.button("Continue to implementation");
  flow = (await list()).flows[0];
  assert.deepEqual(
    flow.steps.slice(0, 2).map((s) => s.state),
    ["done", "done"],
  );
  assert.notEqual(flow.steps[0].child, flow.steps[1].child);
  const review = await host.invoke("workspace_query", {
    request: { kind: "messages", id: flow.steps[1].child },
  });
  assert.ok(review.find((m) => m.role === "user").text.includes("Design result for report"));
  await v.click("Continue to implementation");
  await v.click("Mark my step complete");
  await v.find(() => v.doc.body.textContent.includes("Flow completed"), "entire plan finished");
  flow = (await list()).flows[0];
  assert.equal(flow.state, "done");
  assert.deepEqual(
    flow.steps.filter((s) => s.branch).map((s) => s.branch),
    ["reports/design", "reports/build"],
  );
  await v.click("Save flow template");
  await v.click("Use template · Report pipeline");
  assert.equal((await list()).flows.filter((f) => f.state === "draft").length, 1);
});

test("natural-language bot proposal stays a draft, retry repeats only its failed child, foreign projects and replay are rejected", async (t) => {
  const h = await makeWorkspaceHost(t);
  const act = (request) => h.invoke("workspace_mutate", { request });
  const paths = {};
  for (const [org, name] of [
    ["personal", "Plan"],
    ["work", "Foreign"],
  ]) {
    const path = join(h.root, name);
    await mkdir(path);
    paths[org] = (await act({ kind: "connectProject", org, path })).id;
  }
  const bot = (await act({ kind: "newBot", org: "personal", name: "Flow bot" })).id;
  const thread = (await act({ kind: "newThread", space: bot, title: "Automate report" })).id;
  const options = { runner: "codex", model: "", effort: null };
  const plan = {
    title: "Retry report",
    steps: [
      { kind: "work", title: "Prepare report", project: paths.personal, branch: "reports/base" },
      {
        kind: "work",
        title: "Fail once",
        project: paths.personal,
        branch: "reports/next",
        base: "reports/base",
      },
    ],
  };
  const command = (action) => h.invoke("bot_flow", { thread, action });
  await assert.rejects(
    command({
      op: "propose",
      id: crypto.randomUUID(),
      draft: { ...plan, steps: [{ kind: "work", title: "Outside", project: paths.work }] },
      options,
    }),
    /scope/,
  );
  await h.invoke("workspace_run", {
    request: {
      id: thread,
      request: crypto.randomUUID(),
      text: `Fixture flow ${JSON.stringify(plan)}`,
    },
    options,
  });
  const [draft] = (await command({ op: "list" })).flows;
  assert.equal(draft.state, "draft");
  assert.equal(draft.steps.filter((s) => s.child).length, 0);
  const approved = await command({ op: "approve", id: draft.id, rev: draft.rev });
  const [failed] = approved.flows;
  assert.equal(failed.state, "failed");
  assert.equal(failed.steps[0].state, "done");
  assert.match(failed.steps[1].error, /Synthetic failure/);
  const [done] = (await command({ op: "retry", id: failed.id, rev: failed.rev })).flows;
  assert.equal(done.state, "done");
  assert.equal(done.steps[0].child, failed.steps[0].child);
  assert.notEqual(done.steps[1].child, failed.steps[1].child);
  await assert.rejects(command({ op: "retry", id: failed.id, rev: failed.rev }), /changed/);
  assert.equal(await h.invoke("fixture_flow_autonomy"), 0);
});
