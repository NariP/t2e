import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type GitLite,
  type PlanStep,
  branchTree,
  progress,
  stepState,
} from "../src/lib/plan-view.ts";
import { textFor } from "../src/lib/translation.ts";
const steps: PlanStep[] = [
  { id: "s1", title: "목록", after: [], sessionId: "a" },
  { id: "s2", title: "상세", after: [], sessionId: "b" },
  { id: "s3", title: "공유", after: ["s2"], sessionId: null },
  { id: "s4", title: "필터", after: ["s1"], sessionId: null },
];
const status: Record<string, string> = { a: "completed", b: "running" };
test("steps read state from sessions and prerequisites", () => {
  const st = steps.map((s) =>
    stepState(
      s,
      steps,
      (id) => status[id],
      () => null,
    ),
  );
  assert.deepEqual(st, ["done", "running", "blocked", "ready"]);
  assert.deepEqual(progress(st), { done: 1, total: 4, percent: 25 });
  const merged = stepState(
    steps[1],
    steps,
    (id) => status[id],
    () => ({
      repo: "r",
      branch: "b",
      mergeInto: null,
      pr: { number: 2, state: "MERGED", base: "develop" },
      changed: 0,
    }),
  );
  assert.equal(merged, "done", "PR이 머지되면 끝난 조각");
});
test("branch stack follows PR targets and warns on deep or orphaned stacks", () => {
  const g = (branch: string, base: string, state = "OPEN"): GitLite => ({
    repo: "widget",
    branch,
    mergeInto: base,
    pr: { number: branch.length, state, base },
    changed: 0,
  });
  const tree = branchTree(
    [
      g("feat/a", "develop", "MERGED"),
      g("feat/b", "feat/a"),
      g("feat/c", "feat/b"),
      g("feat/d", "feat/c"),
    ],
    textFor("ko"),
  );
  assert.equal(tree.length, 1);
  assert.equal(tree[0].branch, "develop");
  const a = tree[0].children[0];
  const b = a.children[0];
  const c = b.children[0];
  const d = c.children[0];
  assert.equal(d.depth, 4);
  assert.ok(
    b.warnings.some((w) => w.includes("이미 머지됨")),
    "아래 브랜치가 머지되면 대상 바꾸기 경고",
  );
  assert.ok(c.warnings.some((w) => w.includes("3단")));
  assert.equal(a.warnings.length, 0);
});
