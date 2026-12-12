import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadPart2() {
  const dom = new JSDOM(
    '<!doctype html><html lang="ko"><body><div id="root"></div></body></html>',
    {
      url: "https://fixture.invalid/",
    },
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });

  const dir = mkdtempSync(join(tmpdir(), "t2e-p1-part2-"));
  try {
    const outFile = join(dir, "bundle.mjs");
    await build({
      stdin: {
        contents: `
          import React, { act } from "react";
          import { createRoot } from "react-dom/client";
          export {
            SkillPromotionBanner,
            buildContinueInProjectPrompt,
            resolveOrgScopeBadge,
          } from "./src/components/session-banners.tsx";
          export {
            BeforeAfterVerificationCard,
            isVerificationRegressed,
          } from "./src/components/suggestions-panel.tsx";
          export {
            InsightsPanel,
            buildLocalInsights,
          } from "./src/components/insights-panel.tsx";
          const roots = [];
          export function renderInto(target, Component, props) {
            const root = createRoot(target);
            roots.push(root);
            act(() => {
              root.render(React.createElement(Component, props));
            });
            return root;
          }
          export function unmountAll() {
            act(() => {
              while (roots.length) {
                const r = roots.pop();
                r?.unmount();
              }
            });
          }
        `,
        resolveDir: rootDir,
        loader: "tsx",
      },
      alias: { "@": resolve(rootDir, "src") },
      bundle: true,
      outfile: outFile,
      format: "esm",
      jsx: "automatic",
      loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
      define: {
        "process.env.NODE_ENV": '"test"',
        "import.meta.env.MODE": '"test"',
        "import.meta.env.DEV": "false",
      },
    });
    const mod = await import(pathToFileURL(outFile).href);
    return {
      mod,
      dom,
      close: () => {
        mod.unmountAll();
        dom.window.close();
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("SkillPromotionBanner renders 3x repeated prompt suggestion with explicit org_scope badge", async () => {
  const { mod, dom, close } = await loadPart2();
  try {
    const personal = mod.resolveOrgScopeBadge("personal");
    assert.match(personal.label, /개인/);

    const actions: string[] = [];
    const rootEl = dom.window.document.getElementById("root")!;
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
  } finally {
    close();
  }
});

test("BeforeAfterVerificationCard surfaces metrics, diff preview, and rollback warning on regression", async () => {
  const { mod, dom, close } = await loadPart2();
  try {
    const regressedData = {
      id: "ver-1",
      title: "Tighten planner tool prompt",
      before: { successRate: 92, correctionRate: 8, sampleCount: 25 },
      after: { successRate: 76, correctionRate: 24, sampleCount: 25 },
      diffPreview: "- allow broad edits\n+ require confirmation before edits",
    };
    assert.equal(mod.isVerificationRegressed(regressedData), true);

    const events: string[] = [];
    const rootEl = dom.window.document.getElementById("root")!;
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
    buttons
      .find((b) => b.textContent?.includes("무시") || b.textContent?.includes("닫기"))
      ?.click();
    assert.deepEqual(events, ["dismiss"]);
  } finally {
    close();
  }
});

test("buildLocalInsights and Continue in Project prompt builder compute hotspots and context handoff", async () => {
  const { mod, dom, close } = await loadPart2();
  try {
    const summary = mod.buildLocalInsights({
      org: "all",
      projects: [{ id: "p-1", name: "CoreApp", org: "personal", path: "/tmp/core" }],
      bots: [{ id: "b-1", name: "ReleaseBot", org: "personal", sessionIds: ["s-1"] }],
      sessions: [
        {
          id: "s-1",
          projectId: "p-1",
          provider: "claude",
          title: "Fix flaky test",
          botId: "b-1",
          status: "completed",
          archived: false,
          usage: {
            context: { usedTokens: 82000, windowTokens: 200000 },
            cache_read_input_tokens: 72000,
            input_tokens: 8000,
          },
          followUps: [{ state: "done" }, { state: "done" }],
          settingsHistory: [],
          messages: [{ id: "m-1", role: "user", text: "Fix timing bug in worker pool" }],
        },
      ],
    });
    assert.equal(summary.totalSessions, 1);
    assert.equal(summary.totalTokens, 82000);
    assert.equal(summary.avgCacheHitRate, 90);
    assert.equal(summary.totalCorrections, 2);
    assert.equal(summary.hotspots[0]?.title, "Fix flaky test");

    const handoff = mod.buildContinueInProjectPrompt({
      title: "Architecture check",
      messages: [
        { role: "user", text: "Compare queue vs lock design" },
        { role: "assistant", text: "Recommended 2-tier lock design" },
      ],
    });
    assert.match(handoff, /Architecture check/);
    assert.match(handoff, /Recommended 2-tier lock design/);

    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.InsightsPanel, {
      org: "all",
      onOpenSession: () => {},
      overrideData: summary,
    });
    const text = rootEl.textContent ?? "";
    assert.match(text, /Fix flaky test/);
    assert.match(text, /90%/);

    const diagEl = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(diagEl);
    const noClientCacheSummary = { ...summary, avgCacheHitRate: null };
    mod.renderInto(diagEl, mod.InsightsPanel, {
      org: "all",
      onOpenSession: () => {},
      overrideData: noClientCacheSummary,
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
              message: "첫 턴의 공통 지침을 줄이고 필요한 기억만 뒤로 보내세요.",
            },
          ],
        },
      },
    });
    const diagText = diagEl.textContent ?? "";
    assert.match(diagText, /42%/);
    assert.match(diagText, /Turn-1 비대화/);
    assert.match(diagText, /bot-alpha/);
    assert.match(diagText, /캐시 스래싱/);
    assert.match(diagText, /첫 턴의 공통 지침을 줄이고/);
  } finally {
    close();
  }
});
