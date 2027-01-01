import assert from "node:assert/strict";
import { test } from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import {
  type SessionGit,
  gitConfirmText,
  mergeTarget,
  prLabel,
} from "../src/lib/session-git-format.ts";
import { textFor } from "../src/lib/translation.ts";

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

test("prLabel names the open, draft, merged and closed states and is empty without a PR", () => {
  const withPr = (state: "OPEN" | "MERGED" | "CLOSED", draft: boolean): SessionGit => ({
    ...base,
    pr: { number: 12, url: "https://github.com/org/repo/pull/12", state, base: "main", draft },
  });
  const cases = [
    { git: base, ko: null, en: null },
    { git: withPr("OPEN", false), ko: "PR #12 열림", en: "PR #12 open" },
    { git: withPr("OPEN", true), ko: "PR #12 초안", en: "PR #12 draft" },
    { git: withPr("MERGED", false), ko: "PR #12 머지됨", en: "PR #12 merged" },
    { git: withPr("CLOSED", false), ko: "PR #12 닫힘", en: "PR #12 closed" },
  ];
  for (const { git, ko, en } of cases) {
    assert.equal(prLabel(git, textFor("ko")), ko);
    assert.equal(prLabel(git, textFor("en")), en);
  }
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

test("the Git confirmation", (t) => {
  t.after(() => setDisplayLanguage("ko"));
  const run = () => gitConfirmText({ op: "push" });
  setDisplayLanguage("ko");
  assert.deepEqual(run(), '이 Git 작업을 실행할까요?\n{\n  "op": "push"\n}');
  setDisplayLanguage("en");
  assert.deepEqual(run(), 'Run this Git action?\n{\n  "op": "push"\n}');
});
