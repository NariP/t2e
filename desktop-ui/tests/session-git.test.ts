import assert from "node:assert/strict";
import { test } from "node:test";
import { type SessionGit, mergeTarget, prLabel } from "../src/lib/session-git-format.ts";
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
