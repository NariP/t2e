import assert from "node:assert/strict";
import { test } from "node:test";
import { launch } from "./fixtures/scripted-run.mjs";

const bash = (command) => ({ tool: { tool_name: "Bash", input: { command } } });
const app = (action, input) => ({ app: { action, input } });

test("a run that keeps asking is told to submit one plan, and the approved plan runs its exact commands", async (t) => {
  const run = launch(t, {
    reply: "allow",
    config: { language: "ko" },
    steps: [
      bash("python3 export.py > out.txt"),
      bash("sleep 20; cat out.txt"),
      bash("git push origin main"),
      bash("python3 export.py --all > all.txt"),
      app("approval_plan", {
        summary: "Export and read",
        steps: [
          { tool: "Bash", command: "python3 export.py --all > all.txt", summary: "Export all" },
          {
            tool: "Bash",
            command: "for f in out.txt all.txt; do wc -l $f; done",
            summary: "Count",
          },
        ],
      }),
      bash("python3  export.py --all > all.txt"),
      bash("for f in out.txt all.txt; do  wc -l $f; done"),
    ],
  });
  await run.done();
  const answers = run
    .records()
    .filter((entry) => entry.tool === "Bash")
    .map((entry) => entry.answer);
  assert.equal(answers.length, 6);
  assert.deepEqual(
    answers.slice(0, 3).map((a) => a.behavior),
    ["allow", "allow", "allow"],
  );
  assert.equal(answers[3].behavior, "deny");
  assert.deepEqual(
    { ...JSON.parse(answers[3].message), error: undefined },
    { error: undefined, code: "plan_required", useInstead: "approval_plan" },
  );
  assert.deepEqual(
    answers.slice(4).map((a) => a.behavior),
    ["allow", "allow"],
  );
  const cards = run.events.filter((event) => event.type === "approval");
  assert.equal(cards.length, 4);
  assert.equal(cards[3].presentation?.title ?? cards[3].title, "작업 계획 승인");
});

test("a read-only or bypass run never refuses for a missing plan", async (t) => {
  const run = launch(t, {
    reply: "allow",
    config: { permissionMode: "bypass" },
    steps: [1, 2, 3, 4, 5].map((n) => bash(`git push origin b${n}`)),
  });
  await run.done();
  const answers = run
    .records()
    .filter((entry) => entry.tool === "Bash")
    .map((entry) => entry.answer);
  assert.equal(answers.length, 5);
  assert.ok(answers.every((a) => a.behavior === "allow"));
});
