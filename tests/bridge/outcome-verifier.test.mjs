import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { showIn } from "../../integrations/agent-bridge/language.ts";
import { createOutcomeVerifier } from "../../integrations/agent-bridge/outcome-verifier.ts";
import { taskOutcome } from "../../integrations/agent-bridge/task-outcome.ts";
import { launch } from "./fixtures/scripted-run.mjs";

const validCompleted = {
  status: "completed",
  summary: "Checked release state",
  evidence: ["verified status"],
  remaining: [],
  evidenceKind: "direct",
  basis: "tool output",
};

test("taskOutcome validates caveats and counts invariants cleanly", () => {
  const ok = taskOutcome({
    ...validCompleted,
    caveats: ["  skipped deploy per request  "],
    counts: { found: 12, included: 9, excluded: 3, excludedReason: "archived items" },
  });
  assert.deepEqual(ok.caveats, ["skipped deploy per request"]);
  assert.deepEqual(ok.counts, {
    found: 12,
    included: 9,
    excluded: 3,
    excludedReason: "archived items",
  });
  assert.throws(() =>
    taskOutcome({
      ...validCompleted,
      counts: { found: 10, included: 8, excluded: 3, excludedReason: "x" },
    }),
  );
  assert.throws(() =>
    taskOutcome({ ...validCompleted, counts: { found: 10, included: 7, excluded: 3 } }),
  );
  assert.throws(() => taskOutcome({ ...validCompleted, caveats: Array(11).fill("gap") }));
});

test("botChat zero-tool direct completion downgrades to inferred without blocking, while non-botChat stays direct", (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const botVerifier = createOutcomeVerifier();
  botVerifier.configure({ botChat: true, prompt: "What is our deployment status?" });
  botVerifier.observeEvent({ type: "app_tool", action: "help", args: {} });
  const checked = botVerifier.verify(taskOutcome(validCompleted));
  assert.equal(checked.ok, true);
  assert.equal(checked.outcome.evidenceKind, "inferred");
  assert.match(checked.outcome.caveats[0], /직접 조회 도구/);

  const projectVerifier = createOutcomeVerifier();
  projectVerifier.configure({ botChat: false, prompt: "Summarize" });
  const direct = projectVerifier.verify(taskOutcome(validCompleted));
  assert.equal(direct.ok, true);
  assert.equal(direct.outcome.evidenceKind, "direct");
});

test("dev server without visual inspection nudges once then passes unconditionally with caveat", (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const verifier = createOutcomeVerifier();
  verifier.configure({ botTask: true, prompt: "Start preview and verify layout" });
  verifier.observeEvent({ type: "app_tool", action: "dev_servers", args: { action: "start" } });

  const first = verifier.verify(taskOutcome(validCompleted));
  assert.equal(first.ok, false);
  assert.equal(first.code, "verification_nudge");

  const second = verifier.verify(taskOutcome(validCompleted));
  assert.equal(second.ok, true);
  assert.deepEqual(second.outcome.caveats, ["브라우저 실화면 미검증"]);
});

test("prompt scope exclusions and rate-limits bypass nudges without hurting usability", (t) => {
  t.after(() => showIn(undefined));
  showIn("ko");
  const visualExcluded = createOutcomeVerifier();
  visualExcluded.configure({
    botTask: true,
    prompt: "정지 이미지까지만 뽑고 ## 하지 말 것\n- 렌더 금지",
  });
  visualExcluded.observeEvent({
    type: "app_tool",
    action: "dev_servers",
    args: { action: "start" },
  });
  assert.equal(visualExcluded.verify(taskOutcome(validCompleted)).ok, true);

  const reviewOnly = createOutcomeVerifier();
  reviewOnly.configure({ botTask: true, prompt: "심사까지만 진행하고 재조회 단계는 빼줘" });
  reviewOnly.observeEvent({ type: "app_tool", action: "git", args: { operation: "push" } });
  assert.equal(reviewOnly.verify(taskOutcome(validCompleted)).ok, true);

  const limited = createOutcomeVerifier();
  limited.configure({ botTask: true, prompt: "Deploy and check status" });
  limited.observeEvent({ type: "app_tool", action: "deployments", args: { action: "request" } });
  limited.observeToolResult({ error: "API rate limit 429" });
  const pass = limited.verify(taskOutcome(validCompleted));
  assert.equal(pass.ok, true);
  assert.deepEqual(pass.outcome.caveats, ["호출 한도로 변경 후 재조회 생략"]);
});

test("audio cut truncation in sentence_timing + timeline triggers one nudge then passes with caveat", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "t2e-cut-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "render"));
  writeFileSync(
    join(dir, "render", "sentence_timing.json"),
    JSON.stringify([{ cutId: "cut-03", speechDuration: 4.2 }]),
  );
  writeFileSync(
    join(dir, "render", "timeline.json"),
    JSON.stringify({ cuts: [{ cutId: "cut-03", duration: 3.1 }] }),
  );

  const verifier = createOutcomeVerifier();
  verifier.configure({ botTask: true, cwd: dir, prompt: "Render cut timeline" });
  verifier.observeEvent({ type: "activity", text: "Write", detail: "{}" });

  const nudge = verifier.verify(taskOutcome(validCompleted));
  assert.equal(nudge.ok, false);
  assert.equal(nudge.code, "verification_nudge");
  assert.match(nudge.error, /cut-03/);

  const retry = verifier.verify(taskOutcome(validCompleted));
  assert.equal(retry.ok, true);
  assert.match(retry.outcome.caveats[0], /cut-03/);
});

test("agent bridge enforces one verification nudge and records caveat on retry", async (t) => {
  const run = launch(t, {
    reply: "allow",
    config: { botTask: true, prompt: "Run dev server and verify UI", language: "ko" },
    steps: [
      { app: { action: "dev_servers", input: { action: "start" } } },
      { app: { action: "task_result", input: validCompleted } },
      { app: { action: "task_result", input: validCompleted } },
    ],
  });
  const done = await run.done();
  assert.equal(done.status, "completed");
  assert.equal(done.outcome.status, "completed");
  assert.deepEqual(done.outcome.caveats, ["브라우저 실화면 미검증"]);
  const taskCalls = run.records().filter((row) => row.app === "task_result");
  assert.equal(taskCalls.length, 2);
});

test("English display still honors Korean scope and quota notices", (t) => {
  t.after(() => showIn(undefined));
  showIn("en");
  for (const prompt of ["렌더 금지", "## Do not\n브라우저", "do not render"]) {
    const check = createOutcomeVerifier();
    check.configure({ botTask: true, prompt });
    check.observeEvent({ type: "app_tool", action: "dev_servers", args: { action: "start" } });
    assert.equal(check.verify(taskOutcome(validCompleted)).ok, true);
  }
  for (const prompt of ["재조회 생략", "## Do not\n확인 호출", "skip recheck"]) {
    const check = createOutcomeVerifier();
    check.configure({ botTask: true, prompt });
    check.observeEvent({ type: "app_tool", action: "git", args: { operation: "push" } });
    assert.equal(check.verify(taskOutcome(validCompleted)).ok, true);
  }
  for (const error of ["호출 한도", "quota"]) {
    const check = createOutcomeVerifier();
    check.configure({ botTask: true, prompt: "Deploy" });
    check.observeEvent({ type: "app_tool", action: "deployments", args: { action: "request" } });
    check.observeToolResult({ error });
    const result = check.verify(taskOutcome(validCompleted));
    assert.equal(result.ok, true);
    assert.deepEqual(result.outcome.caveats, [
      "Skipped the recheck after the change because of a rate limit.",
    ]);
  }
});
