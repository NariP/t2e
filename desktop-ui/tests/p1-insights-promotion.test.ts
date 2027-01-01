import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleModule, mountModule } from "../../tests/support/ui.mjs";

const bundle = bundleModule(`
  import { SkillPromotionBanner, resolveOrgScopeBadge } from "./components/session-banners";
  import { BeforeAfterVerificationCard, isVerificationRegressed } from "./components/before-after-card";
  import { InsightsPanel } from "./components/insights-panel";
  import { buildLocalInsights } from "./components/insights-policy";
  import { UsageOverview } from "./components/usage-panel";
  import { workspaceStore } from "./lib/workspace-store";
  const press = (button) => act(() => button.click());
  window.mod = {
    SkillPromotionBanner,
    resolveOrgScopeBadge,
    BeforeAfterVerificationCard,
    isVerificationRegressed,
    InsightsPanel,
    buildLocalInsights,
    UsageOverview,
    workspaceStore,
    press,
  };
`);

test("SkillPromotionBanner renders 3x repeated prompt suggestion with explicit org_scope badge", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const personal = mod.resolveOrgScopeBadge("personal");
  assert.match(personal.label, /개인/);

  const actions: string[] = [];
  const rootEl = window.document.getElementById("root")!;
  mod.renderInto(rootEl, mod.SkillPromotionBanner, {
    suggestion: {
      id: "sug-1",
      title: "release-checklist",
      promptPattern: "Run lint, typecheck, and summarize git diff before commit",
      repeatCount: 3,
      orgScope: "personal",
    },
    onPromote: () => actions.push("promote"),
    onDismiss: () => actions.push("dismiss"),
  });
  const text = rootEl.textContent ?? "";
  assert.match(text, /3회/);
  assert.match(text, /개인/);
  assert.match(text, /release-checklist/);

  const buttons = [...rootEl.querySelectorAll("button")];
  buttons.find((b) => b.textContent?.includes("스킬로 승격"))?.click();
  assert.deepEqual(actions, ["promote"]);
});

test("BeforeAfterVerificationCard surfaces metrics, diff preview, and rollback warning on regression", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const regressedData = {
    id: "ver-1",
    title: "Tighten planner tool prompt",
    before: { successRate: 92, correctionRate: 8, sampleCount: 25 },
    after: { successRate: 76, correctionRate: 24, sampleCount: 25 },
    diffPreview: "- allow broad edits\n+ require confirmation before edits",
  };
  assert.equal(mod.isVerificationRegressed(regressedData), true);

  const events: string[] = [];
  const rootEl = window.document.getElementById("root")!;
  mod.renderInto(rootEl, mod.BeforeAfterVerificationCard, {
    data: regressedData,
    onApprove: () => events.push("approve"),
    onDismiss: () => events.push("dismiss"),
  });
  const text = rootEl.textContent ?? "";
  assert.match(text, /롤백 권장|성능 하락/);
  assert.match(text, /92%/);
  assert.match(text, /76%/);
  assert.match(text, /require confirmation/);

  const buttons = [...rootEl.querySelectorAll("button")];
  buttons.find((b) => b.textContent?.includes("무시") || b.textContent?.includes("닫기"))?.click();
  assert.deepEqual(events, ["dismiss"]);
});

test("local insights total the open sessions, list the hotspot that opens its session, and fall back to the reported cache rate", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const session = {
    id: "s-1",
    projectId: "p-1",
    provider: "claude",
    title: "Fix flaky test",
    botId: "b-1",
    status: "completed",
    archived: false,
    updatedAt: "2026-12-12T00:00:00Z",
    usage: {
      context: { usedTokens: 82000, windowTokens: 200000 },
      cache_read_input_tokens: 72000,
      input_tokens: 8000,
    },
    followUps: [{ text: "one" }, { text: "two" }],
    settingsHistory: [],
    activities: [],
    approvals: [],
    messages: [{ id: "m-1", role: "user", text: "Fix timing bug in worker pool" }],
  };
  const workspace = {
    projects: [{ id: "p-1", name: "CoreApp", org: "personal", path: "/synthetic/core" }],
    bots: [{ id: "b-1", name: "ReleaseBot", org: "personal", sessionIds: ["s-1"] }],
    sessions: [session],
  };
  const summary = mod.buildLocalInsights({ org: "all", ...workspace });
  assert.equal(summary.totalSessions, 1);
  assert.equal(summary.totalTokens, 82000);
  assert.equal(summary.avgCacheHitRate, 90);
  assert.equal(summary.totalPendingFollowUps, 2);
  assert.equal(summary.hotspots[0]?.title, "Fix flaky test");
  const active = mod.buildLocalInsights({
    org: "all",
    projects: [],
    sessions: [
      { usage: { context: { usedTokens: 25 }, input_tokens: 900 } },
      { usage: { last: { totalTokens: 50 } }, followUps: [{ text: "later" }] },
      { usage: { input_tokens: 1000, output_tokens: 200 } },
      { archived: true, usage: { context: { usedTokens: 500 } }, followUps: [{}] },
    ],
  });
  assert.equal(active.totalTokens, 75);
  assert.equal(active.totalPendingFollowUps, 1);

  const opened: Record<string, unknown>[] = [];
  mod.workspaceStore.setState({ data: workspace, error: "" });
  const rootEl = window.document.getElementById("root")!;
  mod.renderInto(rootEl, mod.InsightsPanel, {
    org: "all",
    onOpenSession: (seed: Record<string, unknown>) => opened.push(seed),
  });
  const text = rootEl.textContent ?? "";
  assert.match(text, /Fix flaky test/);
  assert.match(text, /ReleaseBot/);
  assert.match(text, /현재 컨텍스트 합계82K/);
  assert.match(text, /대기 중인 후속 요청2건/);
  assert.match(text, /대기 2건/);
  assert.match(text, /90%/);
  const open = [...rootEl.querySelectorAll("button")].find((b) => b.textContent === "열기");
  assert.ok(open);
  mod.press(open);
  assert.equal(opened.length, 1);
  const { nonce, ...seed } = opened[0] ?? {};
  assert.equal(typeof nonce, "number");
  assert.deepEqual(seed, { projectId: "p-1", sessionId: "s-1", prompt: "", provider: "claude" });

  mod.workspaceStore.setState({
    data: {
      ...workspace,
      sessions: [{ ...session, usage: { context: { usedTokens: 82000, windowTokens: 200000 } } }],
    },
    error: "",
  });
  const diagEl = window.document.createElement("div");
  window.document.body.appendChild(diagEl);
  mod.renderInto(diagEl, mod.InsightsPanel, {
    org: "all",
    onOpenSession: () => {},
    report: {
      collectedAt: "2026-12-12T12:00:00Z",
      startDate: "2026-12-05",
      today: "2026-12-12",
      rows: [],
      filesScanned: 1,
      warnings: [],
      claudeFound: true,
      codexFound: false,
      pricingDate: "2026-12-12",
      insights: {
        cacheHitRate: 0.42,
        turn1Alerts: [
          {
            runner: "claude",
            sessionId: "sess-heavy",
            botId: "bot-alpha",
            inputTokens: 48000,
            totalInputTokens: 68000,
          },
        ],
        cacheAlerts: [
          {
            entity: "sessionId",
            targetId: "sess-thrash",
            reason: "writeBurst",
            turns: 5,
            cacheHitRate: 0.41,
          },
        ],
        recommendations: [
          {
            severity: "warning",
            category: "turn1Bloat",
            targetId: "bot-alpha",
            message: "Trim the shared first-turn instructions.",
          },
        ],
      },
    },
  });
  const diagText = diagEl.textContent ?? "";
  assert.match(diagText, /평균 캐시 히트율42%/);
  assert.match(diagText, /Turn-1 비대화/);
  assert.match(diagText, /bot-alpha/);
  assert.match(diagText, /캐시 스래싱/);
  assert.match(diagText, /Trim the shared first-turn instructions\./);
});

const usageRow = {
  date: "2026-12-12",
  provider: "claude",
  model: "unpriced",
  tokens: { input: 2, cacheRead: 0, cacheWrite: 0, cacheWriteHour: 0, output: 0 },
  requests: 1,
  sessions: 1,
  estimatedUsd: null,
};

const usageReport = {
  today: usageRow.date,
  startDate: "2026-12-06",
  collectedAt: "2026-12-12T12:00:00Z",
  pricingDate: "2026-12-09",
  filesScanned: 1,
  warnings: [],
  rows: [usageRow, { ...usageRow, model: "priced", estimatedUsd: 0 }],
  profiles: [
    { ...usageRow, key: "mixed", label: "Mixed", estimatedUsd: 1.5, hasUnpriced: true },
    { ...usageRow, key: "unknown", label: "Unknown", hasUnpriced: true },
    { ...usageRow, key: "known", label: "Known", estimatedUsd: 2, hasUnpriced: false },
  ],
};

test("usage profiles distinguish partial estimates and use only the report pricing date", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const root = window.document.createElement("div");
  const props = { loading: false, expanded: true, error: "", refresh: () => {} };
  mod.renderInto(root, mod.UsageOverview, { ...props, report: usageReport });
  const profiles = root.querySelectorAll(".usage-profile-stats");
  assert.match(profiles[0].textContent ?? "", /\$1\.50 · 가격 확인 모델만/);
  assert.match(profiles[1].textContent ?? "", /단가 미등록/);
  assert.doesNotMatch(profiles[2].textContent ?? "", /가격 확인 모델만|단가 미등록/);
  assert.ok(root.textContent?.includes(usageReport.pricingDate));
  const empty = window.document.createElement("div");
  mod.renderInto(empty, mod.UsageOverview, { ...props, report: null });
  assert.match(empty.textContent ?? "", /단가 확인: —/);
});

test("insights distinguish partial zero, unpriced and fully priced costs", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const priced = { ...usageRow, estimatedUsd: 2 };
  for (const [rows, expected] of [
    [usageReport.rows, "$0.00 · 가격 확인 모델만"],
    [[usageRow], "단가 미등록"],
    [[priced], "$2.00"],
    [[{ ...priced, hasUnpriced: true }], "$2.00 · 가격 확인 모델만"],
  ] as const) {
    const root = window.document.createElement("div");
    mod.renderInto(root, mod.InsightsPanel, { org: "all", report: { ...usageReport, rows } });
    const cost = root.querySelector(".insights-meta-row span:last-child");
    assert.equal(cost?.textContent, `추정 비용 ${expected}`);
  }
});
