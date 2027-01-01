import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleModule, mountModule } from "../../tests/support/ui.mjs";

const bundle = bundleModule(`
  import { SoulDiffCard, computeSoulDiffLines } from "./components/bot-settings";
  import { draftFromView, lineChars, sectionsInput } from "./lib/bot-memory";
  import {
    BotTaskBoard,
    resolveSubagentCount,
    resolveWorktreeBuildLock,
  } from "./components/bot-task-board";
  import * as indicator from "./components/context-indicator";
  window.mod = {
    ...indicator,
    SoulDiffCard,
    computeSoulDiffLines,
    draftFromView,
    lineChars,
    sectionsInput,
    BotTaskBoard,
    resolveSubagentCount,
    resolveWorktreeBuildLock,
  };
`);

test("bot memory sections come as JSON and save as JSON lines, and the SOUL diff card works", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const view = {
    sections: {
      soul: ["Calm release manager"],
      facts: ["Repo uses pnpm workspace"],
      doNot: [],
      other: ["Always check PR status"],
      lessons: [
        {
          key: "cli",
          text: "Use the logged-in CLI first",
          source: "feedback",
          updatedAt: 1797000000,
        },
        { key: "old", text: "Old lesson", source: "bot", updatedAt: 1796000000 },
      ],
    },
    openThreads: [{ kind: "needsInput", id: "t1", title: "Draft copy", detail: "Which headline?" }],
    limits: { lineChars: 8000, lessons: 30, lessonChars: 3000 },
  };
  const draft = mod.draftFromView(view);
  assert.equal(draft.other, "Always check PR status");
  assert.deepEqual(draft.lessonKeys, ["cli", "old"]);
  assert.deepEqual(
    structuredClone(
      mod.sectionsInput({ ...draft, doNot: " Never push to main \n\n", lessonKeys: ["cli"] }),
    ),
    {
      soul: ["Calm release manager"],
      facts: ["Repo uses pnpm workspace"],
      doNot: ["Never push to main"],
      other: ["Always check PR status"],
      lessonKeys: ["cli"],
    },
  );
  assert.equal(
    mod.lineChars(draft),
    "Always check PR status\n\n## SOUL\nCalm release manager\n\n## Curated Facts\nRepo uses pnpm workspace"
      .length,
  );

  const diff = mod.computeSoulDiffLines("Calm release manager", "Calm & strict release manager");
  assert.ok(diff.some((d: { kind: string }) => d.kind === "remove"));
  assert.ok(diff.some((d: { kind: string }) => d.kind === "add"));

  const rootEl = window.document.getElementById("root")!;
  let decision = "";
  mod.renderInto(rootEl, mod.SoulDiffCard, {
    proposal: {
      id: "prop-1",
      before: "Calm release manager",
      after: "Calm & strict release manager",
      reason: "Clarify review policy",
    },
    onApprove: () => {
      decision = "approved";
    },
    onReject: () => {
      decision = "rejected";
    },
  });
  assert.match(rootEl.textContent ?? "", /SOUL/);
  const buttons = [...rootEl.querySelectorAll("button")];
  buttons.find((b) => b.textContent?.includes("승인"))?.click();
  assert.equal(decision, "approved");
});

test("BotTaskBoard shows the Subagent count, the Worktree Build Lock badge, each feature branch and one section per plan", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const parentSession = {
    id: "sess-parent",
    featureBranch: "feat/backend",
    planId: "release",
    planTitle: "Release",

    projectId: "proj-1",
    provider: "claude",
    title: "Implement feature",
    remoteId: null,
    status: "running",
    archived: false,
    reviewOnly: false,
    model: null,
    effort: null,
    settingsHistory: [],
    messages: [],
    activities: [{ text: "Build lock queued", detail: "t2e:build-lock:waiting" }],
    approvals: [],
    error: null,
    updatedAt: "2026-12-12T10:00:00.000Z",
    context: "",
    usage: null,
  };
  const childSession = {
    ...parentSession,
    id: "sess-child",
    status: "queued",
    activities: [],
    featureBranch: "feat/frontend",
    waitingForFeature: { title: "Compile", branch: "feat/frontend", awaitingApproval: false },
  };
  const bot = {
    id: "bot-1",
    name: "ReleaseBot",
    sessionIds: ["sess-parent", "sess-child"],
    taskInfo: {
      "sess-child": {
        projectId: "proj-1",
        requestId: "r-2",
        createdAt: "",
        origin: "",
        parent: "sess-parent",
      },
    },
  };
  assert.equal(mod.resolveSubagentCount(parentSession, bot, [parentSession, childSession]), 1);
  assert.deepEqual(structuredClone(mod.resolveWorktreeBuildLock(parentSession)), {
    state: "waiting",
  });
  assert.equal(mod.resolveSubagentCount({ ...parentSession, subagentCount: 3 }), 3);
  assert.equal(
    mod.resolveWorktreeBuildLock({ ...parentSession, worktreeBuildLock: "holding" }).state,
    "holding",
  );

  const rootEl = window.document.getElementById("root")!;
  mod.renderInto(rootEl, mod.BotTaskBoard, {
    bot,
    sessions: [parentSession, childSession],
    projects: [{ id: "proj-1", name: "Demo", path: "/tmp/demo", org: "personal" }],
    onOpen: () => {},
  });
  const text = rootEl.textContent ?? "";
  assert.match(text, /Subagent 1/);
  assert.match(text, /feat\/frontend/u);
  assert.match(text, /feat\/backend/u);
  assert.match(text, /Compile.*같은 폴더/u);
  assert.equal(rootEl.querySelectorAll(".bot-tasklist-section").length, 1);
  assert.match(rootEl.querySelector(".bot-tasklist-section")?.textContent || "", /Release/u);
  const single = window.document.createElement("div");
  mod.renderInto(single, mod.BotTaskBoard, {
    bot,
    sessions: [parentSession, childSession],
    projects: [],
    only: ["sess-child"],
    onOpen: () => {},
  });
  assert.equal(single.querySelectorAll(".bot-tasklist-section").length, 0);
  assert.equal(single.querySelectorAll(".bot-board > li").length, 1);
  assert.doesNotMatch(single.textContent || "", /feat\/backend/u);

  assert.match(text, /Worktree Build Lock 대기/);
});

test("context usage shows measured Claude and Codex inputs separately from the window total", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  assert.equal(mod.COMPACTION_BOUNDARY_TOKENS, 130000);
  const claude = {
    context: { usedTokens: 117000, windowTokens: 200000 },
    cache_read_input_tokens: 90000,
    input_tokens: 10000,
  };
  const codex = {
    context: { usedTokens: 100000, windowTokens: 200000 },
    last: { inputTokens: 100000, cachedInputTokens: 80000 },
  };
  const summary = mod.buildContextSummary(claude);
  assert.equal(summary.nearCompaction, true);
  assert.equal(summary.compactionPercent, 90);
  assert.equal(summary.cacheHitRate, 90);
  for (const [usage, cached, fresh, percent] of [
    [claude, 90000, 10000, 90],
    [codex, 80000, 20000, 80],
  ] as const) {
    const measured = mod.buildContextSummary(usage);
    assert.deepEqual(structuredClone(measured.segments), [
      { key: "cached", label: "캐시 재사용", hint: "이전 맥락 재사용", tokens: cached, percent },
      {
        key: "fresh",
        label: "신규 입력",
        hint: "이번 턴 새로 읽음",
        tokens: fresh,
        percent: 100 - percent,
      },
    ]);
    const panel = window.document.createElement("div");
    mod.renderInto(panel, mod.ContextUsagePanel, { session: { usage } });
    const text = panel.textContent ?? "";
    assert.match(text, /컨텍스트 사용량/);
    assert.match(text, /자동 압축 기준 · 130,000 토큰/);
    assert.match(text, /캐시 재사용/);
    assert.match(text, /신규 입력/);
    assert.equal(panel.querySelectorAll(".context-usage-bar-segment").length, 2);
    assert.equal(panel.querySelectorAll(".context-usage-row").length, 2);
    if (usage === claude) assert.match(text, /90% · 압축 임박/);
  }
});

test("context usage never estimates a breakdown when the runner only reports totals", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const usage = { context: { usedTokens: 50000, windowTokens: 200000 } };
  const summary = mod.buildContextSummary(usage);
  assert.deepEqual(structuredClone(summary.segments), []);
  assert.equal(summary.cacheHitRate, null);
  assert.equal(summary.nearCompaction, false);
  const panel = window.document.createElement("div");
  mod.renderInto(panel, mod.ContextUsagePanel, { session: { usage } });
  const text = panel.textContent ?? "";
  assert.match(text, /컨텍스트 사용량/);
  assert.match(text, /50,000 \/ 200,000 토큰/);
  assert.match(text, /자동 압축 기준/);
  assert.doesNotMatch(text, /캐시 재사용|신규 입력|추정/);
  assert.ok(!panel.querySelector(".context-usage-list, .context-usage-bar"));
});

test("context usage handles missing counters, cache creation, rounding and bounds", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const summary = mod.buildContextSummary;
  for (const usage of [
    undefined,
    { inputTokens: 10 },
    { cachedInputTokens: 4 },
    { cache_read_input_tokens: 0 },
    { inputTokens: 0, cachedInputTokens: 0 },
    { breakdown: { conversation: 1000 } },
  ]) {
    assert.deepEqual(structuredClone(summary(usage).segments), []);
  }
  const panel = window.document.createElement("div");
  mod.renderInto(panel, mod.ContextUsagePanel, {});
  assert.match(panel.textContent ?? "", /실행기 토큰 보고 대기 중/);
  assert.match(panel.textContent ?? "", /잔여 미확인/);
  assert.equal(summary(undefined).compactionPercent, null);
  const claude = summary({
    cache_read_input_tokens: 1,
    input_tokens: 3,
    cache_creation_input_tokens: 4,
  });
  assert.equal(claude.segments[1].tokens, 7);
  assert.equal(claude.segments[0].percent, 13);
  assert.equal(claude.segments[1].percent, 87);
  const capped = summary({
    context: { usedTokens: 150000 },
    inputTokens: 10,
    cachedInputTokens: 12,
  });
  assert.equal(capped.compactionPercent, 100);
  assert.equal(capped.segments[0].tokens, 10);
  assert.equal(capped.segments[1].tokens, 0);
  assert.equal(summary({ context: { usedTokens: 110499 } }).nearCompaction, false);
  assert.equal(summary({ context: { usedTokens: 110500 } }).nearCompaction, true);
});
