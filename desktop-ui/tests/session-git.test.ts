import assert from "node:assert/strict";
import { test } from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import {
  type SessionGit,
  gitConfirmText,
  mergeTarget,
  prLabel,
} from "../src/lib/session-git-format.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const base: SessionGit = {
  repo: "repo",
  branch: "feat/demo",
  worktree: null,
  changed: 0,
  upstream: "origin/feat/demo",
  mergeInto: "main",
  base: "origin/main",
  ahead: 1,
  behind: 0,
  inProgress: null,
  conflicts: [],
  undo: null,
  pr: null,
};

test("prLabel formats open, draft, merged, closed and empty PR states", () => {
  assert.equal(prLabel(base, textFor("ko")), null);
  assert.equal(
    prLabel(
      {
        ...base,
        pr: {
          number: 12,
          url: "https://github.com/org/repo/pull/12",
          state: "OPEN",
          base: "main",
          draft: false,
        },
      },
      textFor("ko"),
    ),
    "PR #12 열림",
  );
  assert.equal(
    prLabel(
      {
        ...base,
        pr: {
          number: 12,
          url: "https://github.com/org/repo/pull/12",
          state: "OPEN",
          base: "main",
          draft: true,
        },
      },
      textFor("ko"),
    ),
    "PR #12 초안",
  );
  assert.equal(
    prLabel(
      {
        ...base,
        pr: {
          number: 12,
          url: "https://github.com/org/repo/pull/12",
          state: "MERGED",
          base: "main",
          draft: false,
        },
      },
      textFor("ko"),
    ),
    "PR #12 머지됨",
  );
  assert.equal(
    prLabel(
      {
        ...base,
        pr: {
          number: 12,
          url: "https://github.com/org/repo/pull/12",
          state: "CLOSED",
          base: "main",
          draft: false,
        },
      },
      textFor("ko"),
    ),
    "PR #12 닫힘",
  );
});

test("mergeTarget prefers PR base over local mergeInto and upstream branch", () => {
  assert.equal(
    mergeTarget({
      ...base,
      pr: {
        number: 15,
        url: "https://github.com/org/repo/pull/15",
        state: "OPEN",
        base: "release",
        draft: false,
      },
    }),
    "release",
  );
  assert.equal(mergeTarget(base), "main");
  assert.equal(mergeTarget({ ...base, mergeInto: null }), "feat/demo");
});

test("pull request states", () => {
  const run = (t: Text) =>
    [
      { state: "MERGED" },
      { state: "CLOSED" },
      { state: "OPEN", draft: true },
      { state: "OPEN", draft: false },
    ].map((pr) => prLabel({ pr: { number: 7, ...pr } } as never, t));
  assert.deepEqual(run(textFor("ko")), ["PR #7 머지됨", "PR #7 닫힘", "PR #7 초안", "PR #7 열림"]);
  assert.deepEqual(run(textFor("en")), [
    "PR #7 merged",
    "PR #7 closed",
    "PR #7 draft",
    "PR #7 open",
  ]);
});

test("the Git confirmation", (t) => {
  t.after(() => setDisplayLanguage("ko"));
  const run = () => gitConfirmText({ op: "push" });
  setDisplayLanguage("ko");
  assert.deepEqual(run(), '이 Git 작업을 실행할까요?\n{\n  "op": "push"\n}');
  setDisplayLanguage("en");
  assert.deepEqual(run(), 'Run this Git action?\n{\n  "op": "push"\n}');
});
