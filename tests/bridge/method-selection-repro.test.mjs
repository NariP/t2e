import assert from "node:assert/strict";
import { test } from "node:test";
import { launch } from "./fixtures/scripted-run.mjs";

test("reproduction: ungrounded estimates are rejected before run_evidence, and recorded lessons drive grounded pre-approved fallback selection", async (t) => {
  const evidencePayload = {
    spaceId: "proj-1",
    lessons: [
      {
        key: "deploy:browser",
        method: "browser-ui",
        status: "failed",
        durationSecs: 45,
        detail: "SSO timeout",
      },
      {
        key: "deploy:cli",
        method: "cli-deploy",
        status: "completed",
        durationSecs: 4,
        detail: "Direct CLI succeeded",
      },
    ],
  };

  const run = launch(t, {
    reply: "allow",
    onAppTool: (event) => {
      if (event.action === "run_evidence") return evidencePayload;
      return { ok: true };
    },
    steps: [
      {
        app: {
          action: "approval_plan",
          input: {
            summary: "Guess fast deploy without checking prior evidence",
            options: ["cli-deploy (~3s)", "browser-ui (~45s)"],
            chosen: "cli-deploy",
            reason: "Estimated 3s vs 45s",
            steps: [{ tool: "Bash", command: "vercel --prod", summary: "Run CLI deploy" }],
          },
        },
      },
      {
        app: {
          action: "run_evidence",
          input: { query: "deploy", limit: 5 },
        },
      },
      {
        app: {
          action: "approval_plan",
          input: {
            summary: "Deploy via CLI with verified evidence and guarded fallback",
            options: ["cli-deploy (4s completed)", "browser-ui (45s failed)"],
            chosen: "cli-deploy",
            reason: "browser-ui failed at 45s with SSO timeout while cli-deploy completed in 4s",
            evidenceBasis: "run_evidence:deploy:cli",
            probe: { tool: "Bash", command: "vercel whoami", summary: "Verify CLI session" },
            steps: [{ tool: "Bash", command: "vercel --prod", summary: "Run CLI deploy" }],
            fallback: [
              {
                tool: "Bash",
                command: "git push origin feat/smart-fast-bots",
                summary: "Push branch for fallback",
              },
            ],
          },
        },
      },
      { tool: { tool_name: "Bash", input: { command: "vercel whoami" } } },
      { tool: { tool_name: "Bash", input: { command: "vercel --prod" } } },
      { tool: { tool_name: "Bash", input: { command: "git push origin feat/smart-fast-bots" } } },
      {
        app: {
          action: "task_result",
          input: {
            status: "completed",
            summary: "Deployed via pre-approved fallback after CLI check",
            evidence: ["verified CLI auth", "pushed branch via fallback"],
            remaining: [],
            evidenceKind: "direct",
            basis: "CLI output",
            lesson: {
              key: "deploy:cli",
              method: "cli-fallback",
              outcome: "fallback",
              summary: "Used pre-approved fallback cleanly",
            },
          },
        },
      },
    ],
  });

  const done = await run.done();
  assert.equal(done.status, "completed");
  assert.equal(done.outcome.lesson.method, "cli-fallback");

  const records = run.records();
  const planCalls = records.filter((r) => r.app === "approval_plan");
  assert.equal(planCalls.length, 2);
  const firstReply = JSON.parse(planCalls[0].answer.mcp_response.result.content[0].text);
  assert.equal(firstReply.code, "ungrounded_estimate");
  const secondReply = JSON.parse(planCalls[1].answer.mcp_response.result.content[0].text);
  assert.equal(secondReply.approved, true);
  assert.equal(secondReply.steps, 3);

  const approvals = run.events.filter((e) => e.type === "approval");
  assert.equal(approvals.length, 1);
  const presentation = approvals[0].presentation;
  assert.ok(
    presentation.blocks.some(
      (b) => b.label === "Options compared" && b.body.includes("cli-deploy"),
    ),
  );
  assert.ok(
    presentation.targets.some(
      (tgt) => tgt.label === "Basis" && tgt.value === "run_evidence:deploy:cli",
    ),
  );
  assert.match(presentation.steps[0].summary, /^\[Check first\]/);
  assert.match(presentation.steps[2].summary, /^\[Fallback\]/);
  assert.match(presentation.steps[2].caution, /^Caution:/);

  const toolCalls = records.filter((r) => r.tool === "Bash");
  assert.equal(toolCalls.length, 3);
  assert.ok(toolCalls.every((c) => c.answer.behavior === "allow"));
});
