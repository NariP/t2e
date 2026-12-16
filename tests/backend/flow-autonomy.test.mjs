import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

const options = { runner: "codex", model: "", effort: null };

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
  const command = (action) => host.invoke("bot_flow", { thread, action });
  const list = () => command({ op: "list" });
  const fire = (op, flow, extra) => command({ op, id: flow.id, rev: flow.rev, ...extra });
  await command({
    op: "propose",
    id: crypto.randomUUID(),
    draft: {
      title: "Report pipeline",
      steps: [
        { kind: "design", title: "Design report", project, branch: "reports/design" },
        { kind: "user", title: "Read design" },
        { kind: "work", title: "Implement report", project, branch: "reports/build" },
      ],
    },
    options,
  });
  let flow = (await list()).flows[0];
  assert.ok(flow.steps.some((s) => s.title.includes("Review design")));
  assert.equal(flow.state, "draft");
  assert.equal(flow.steps.filter((s) => s.child).length, 0);
  await fire("approve", flow);
  flow = (await list()).flows[0];
  assert.equal(flow.state, "waiting");
  assert.deepEqual(
    flow.steps.slice(0, 2).map((s) => s.state),
    ["done", "done"],
  );
  assert.notEqual(flow.steps[0].child, flow.steps[1].child);
  const review = await host.invoke("workspace_query", {
    request: { kind: "messages", id: flow.steps[1].child },
  });
  assert.ok(review.find((m) => m.role === "user").text.includes("Design result for report"));
  const decision = flow.steps.find((s) => s.state !== "done");
  assert.equal(decision.kind, "decision");
  assert.ok(decision.choices.includes("Continue to implementation"));
  await fire("answer", flow, { choice: "Continue to implementation" });
  flow = (await list()).flows[0];
  assert.equal(flow.state, "waiting");
  assert.equal(flow.steps.find((s) => s.state !== "done").kind, "user");
  await fire("complete", flow);
  flow = (await list()).flows[0];
  assert.equal(flow.state, "done");
  assert.deepEqual(
    flow.steps.filter((s) => s.branch).map((s) => s.branch),
    ["reports/design", "reports/build"],
  );
  const { templates } = await fire("template", flow);
  assert.deepEqual(
    templates.map((item) => item.title),
    ["Report pipeline"],
  );
  await command({ op: "useTemplate", id: crypto.randomUUID(), source: templates[0].id, options });
  assert.equal((await list()).flows.filter((f) => f.state === "draft").length, 1);
});

test("a flow proposed through the flow_propose tool stays a draft behind its card, retry continues only its failed child, foreign projects and replay are rejected", async (t) => {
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
      text: "Plan the report work",
    },
    options,
    tools: [{ action: "flow_propose", args: plan }],
  });
  const [draft] = (await command({ op: "list" })).flows;
  assert.equal(draft.state, "draft");
  const messages = await h.invoke("workspace_query", { request: { kind: "messages", id: thread } });
  assert.ok(
    messages.at(-1).text.includes(`\`\`\`t2e-flow\n${JSON.stringify({ id: draft.id })}\n\`\`\``),
  );
  assert.equal(draft.steps.filter((s) => s.child).length, 0);
  const approved = await command({ op: "approve", id: draft.id, rev: draft.rev });
  const [failed] = approved.flows;
  assert.equal(failed.state, "failed");
  assert.equal(failed.steps[0].state, "done");
  assert.match(failed.steps[1].error, /Synthetic failure/);
  const [done] = (await command({ op: "retry", id: failed.id, rev: failed.rev })).flows;
  assert.equal(done.state, "done");
  assert.equal(done.steps[0].child, failed.steps[0].child);
  assert.equal(failed.steps[1].attempts, 2);
  assert.equal(done.steps[1].child, failed.steps[1].child);
  await assert.rejects(command({ op: "retry", id: failed.id, rev: failed.rev }), /changed/);
  assert.equal(await h.invoke("fixture_flow_autonomy"), 0);
});
