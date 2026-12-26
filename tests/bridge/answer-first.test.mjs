import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedRules, offer, toolHelp } from "../../integrations/agent-bridge/app-tools.ts";
import { taskOutcome } from "../../integrations/agent-bridge/task-outcome.ts";
import { launch } from "./fixtures/scripted-run.mjs";

const answer = {
  status: "partial",
  lead: "The blog branches were created by account-b.",
  items: [
    {
      label: "Branch creator",
      detail: "branch creation record lists account-b",
    },
  ],
  plan: "List the linked pull requests next.",
  evidence: ["branch creation record lists account-b"],
  evidenceKind: "direct",
  basis: "the hosting service's branch creation record",
  remaining: ["list the linked pull requests"],
};

test("a partial report requires structured JSON lead and items and rejects prose-only answer", () => {
  const parsed = taskOutcome(answer);
  assert.equal(parsed.status, "partial");
  assert.equal(parsed.lead, answer.lead);
  assert.equal(parsed.answer, answer.lead);
  assert.deepEqual(parsed.items, answer.items);
  assert.equal(parsed.plan, answer.plan);
  assert.equal(taskOutcome({ ...answer, remaining: [] }).status, "partial");
  assert.equal(
    taskOutcome({
      ...answer,
      lead: undefined,
      answer: "Short lead via answer field",
    }).lead,
    "Short lead via answer field",
  );
  assert.throws(
    () =>
      taskOutcome({
        status: "partial",
        answer: "Long unstructured prose without items...",
        evidence: ["seen"],
        evidenceKind: "direct",
        basis: "log",
        remaining: [],
      }),
    /items/,
  );
  const dashed = taskOutcome({
    ...answer,
    lead: "Summary — part -- detail",
    items: [{ label: "Cause -- A", detail: "Detail — B" }],
    plan: "Fix — now -- verify",
  });
  assert.equal(dashed.lead, "Summary - part - detail");
  assert.deepEqual(dashed.items, [{ label: "Cause - A", detail: "Detail - B" }]);
  assert.equal(dashed.plan, "Fix - now - verify");
  for (const broken of [
    { ...answer, lead: "", answer: "" },
    { ...answer, lead: "a".repeat(221) },
    { ...answer, items: [] },
    {
      ...answer,
      items: Array.from({ length: 13 }, (_, i) => ({ label: `L${i}`, detail: `D${i}` })),
    },
    { ...answer, items: [{ label: "", detail: "detail" }] },
    { ...answer, items: [{ label: "a".repeat(81), detail: "detail" }] },
    { ...answer, items: [{ label: "label", detail: "" }] },
    { ...answer, items: [{ label: "label", detail: "a".repeat(401) }] },
    { ...answer, items: [{ label: "label", detail: "detail", extra: true }] },
    { ...answer, plan: "a".repeat(301) },
    { ...answer, evidence: [] },
    { ...answer, evidenceKind: "likely" },
    { ...answer, basis: "" },
    { ...answer, note: "extra" },
  ])
    assert.throws(() => taskOutcome(broken));
});

test("task_result help names the partial report and its structured JSON fields", () => {
  offer(["help", "wait", "task_result"], [], false);
  const help = toolHelp("task_result").instructions;
  for (const field of [
    "partial",
    "lead",
    "items",
    "label",
    "detail",
    "plan",
    "evidenceKind",
    "basis",
  ])
    assert.match(help, new RegExp(field));
});

test("an answer reported mid-run reaches the app at once and the run keeps going", async (t) => {
  const run = launch(t, {
    reply: "allow",
    config: { botTask: true },
    steps: [
      { app: { action: "task_result", input: answer } },
      { tool: { tool_name: "Bash", input: { command: "gh pr list --head blog-preview" } } },
      {
        app: {
          action: "task_result",
          input: { ...answer, status: "completed", summary: answer.lead, remaining: [] },
        },
      },
    ],
  });
  const done = await run.done();
  const relayed = run.events.filter((event) => event.type === "task_answer");
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].outcome.lead, answer.lead);
  assert.equal(relayed[0].outcome.answer, answer.lead);
  assert.deepEqual(relayed[0].outcome.items, answer.items);
  assert.equal(relayed[0].outcome.evidenceKind, "direct");
  const order = run.events.map((event) => event.type);
  assert.ok(order.indexOf("task_answer") < order.indexOf("approval"));
  assert.equal(done.outcome.status, "completed");
});

test("a completed report must say whether it rests on direct evidence or an inference", () => {
  const done = {
    status: "completed",
    summary: "The branch was opened by account-b.",
    evidence: ["first commit after the base branch is by account-b"],
    remaining: [],
  };
  assert.throws(() => taskOutcome(done), /evidenceKind/);
  assert.throws(() => taskOutcome({ ...done, evidenceKind: "inferred" }), /basis/);
  const labelled = taskOutcome({ ...done, evidenceKind: "inferred", basis: "first commit author" });
  assert.equal(labelled.evidenceKind, "inferred");
  assert.equal(labelled.basis, "first commit author");
  assert.equal(
    taskOutcome({ status: "incomplete", summary: "Blocked", evidence: [], remaining: ["sign in"] })
      .status,
    "incomplete",
  );
});

test("task_result help asks for direct evidence first and explains the inference label", () => {
  offer(["help", "wait", "task_result"], [], false);
  const help = toolHelp("task_result").instructions;
  assert.match(help, /directly records/);
  assert.match(help, /labels as Inferred/);
});
