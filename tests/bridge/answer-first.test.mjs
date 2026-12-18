import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedRules, offer, toolHelp } from "../../integrations/agent-bridge/app-tools.ts";
import { taskOutcome } from "../../integrations/agent-bridge/task-outcome.ts";
import { launch } from "./fixtures/scripted-run.mjs";

const answer = {
  status: "partial",
  answer: "The blog branches were created by account-b.",
  evidence: ["branch creation record lists account-b"],
  evidenceKind: "direct",
  basis: "the hosting service's branch creation record",
  remaining: ["list the linked pull requests"],
};

test("a partial report carries the answer and its evidence kind as JSON fields", () => {
  assert.equal(taskOutcome(answer).status, "partial");
  assert.equal(taskOutcome(answer).answer, answer.answer);
  assert.equal(taskOutcome({ ...answer, remaining: [] }).status, "partial");
  for (const broken of [
    { ...answer, answer: "" },
    { ...answer, evidence: [] },
    { ...answer, evidenceKind: "likely" },
    { ...answer, basis: "" },
    { ...answer, note: "extra" },
  ])
    assert.throws(() => taskOutcome(broken));
});

test("task_result help names the partial report and its JSON fields", () => {
  offer(["help", "wait", "task_result"], [], false);
  const help = toolHelp("task_result").instructions;
  for (const field of ["partial", "answer", "evidenceKind", "basis"])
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
          input: { ...answer, status: "completed", summary: answer.answer, remaining: [] },
        },
      },
    ],
  });
  const done = await run.done();
  const relayed = run.events.filter((event) => event.type === "task_answer");
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].outcome.answer, answer.answer);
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
  assert.match(help, /추정/);
});
