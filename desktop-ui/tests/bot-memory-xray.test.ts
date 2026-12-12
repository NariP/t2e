import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadModules() {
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

  const dir = mkdtempSync(join(tmpdir(), "t2e-bot-xray-"));
  try {
    const outFile = join(dir, "bundle.mjs");
    await build({
      stdin: {
        contents: `
          import React, { act } from "react";
          import { createRoot } from "react-dom/client";
          export {
            SoulDiffCard,
            computeSoulDiffLines,
            parseBotMemory,
            serializeBotMemory,
          } from "./src/components/bot-settings.tsx";
          export {
            BotTaskBoard,
            resolveSubagentCount,
            resolveWorktreeBuildLock,
          } from "./src/components/bot-task-board.tsx";
          export {
            COMPACTION_BOUNDARY_TOKENS,
            ContextXRayPanel,
            buildContextXRay,
          } from "./src/components/context-indicator.tsx";
          export function renderInto(target, Component, props) {
            const root = createRoot(target);
            act(() => {
              root.render(React.createElement(Component, props));
            });
            return root;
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
    return { mod, dom, close: () => dom.window.close() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("bot memory 4-slot parsing, serialization, and SOUL diff card work cleanly", async () => {
  const { mod, dom, close } = await loadModules();
  try {
    const legacy = mod.parseBotMemory("Always check PR status\nPrefer Korean summaries");
    assert.equal(legacy.soul, "");
    assert.equal(legacy.facts, "Always check PR status\nPrefer Korean summaries");
    assert.equal(legacy.doNot, "");
    assert.equal(legacy.openThreads, "");

    const sections = {
      soul: "Calm release manager",
      facts: "Repo uses pnpm workspace",
      doNot: "Never push directly to main",
      openThreads: "Verify AC-33 after merge",
    };
    const serialized = mod.serializeBotMemory(sections);
    assert.deepEqual(mod.parseBotMemory(serialized), sections);

    const diff = mod.computeSoulDiffLines("Calm release manager", "Calm & strict release manager");
    assert.ok(diff.some((d: { kind: string }) => d.kind === "remove"));
    assert.ok(diff.some((d: { kind: string }) => d.kind === "add"));

    const rootEl = dom.window.document.getElementById("root")!;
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
  } finally {
    close();
  }
});

test("BotTaskBoard exposes Subagent count and Worktree Build Lock state badges", async () => {
  const { mod, dom, close } = await loadModules();
  try {
    const parentSession = {
      id: "sess-parent",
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
    const childSession = { ...parentSession, id: "sess-child", activities: [] };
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
    assert.deepEqual(mod.resolveWorktreeBuildLock(parentSession), { state: "waiting" });
    assert.equal(mod.resolveSubagentCount({ ...parentSession, subagentCount: 3 }), 3);
    assert.equal(
      mod.resolveWorktreeBuildLock({ ...parentSession, worktreeBuildLock: "holding" }).state,
      "holding",
    );

    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.BotTaskBoard, {
      bot,
      sessions: [parentSession, childSession],
      projects: [{ id: "proj-1", name: "Demo", path: "/tmp/demo", org: "personal" }],
      onOpen: () => {},
    });
    const text = rootEl.textContent ?? "";
    assert.match(text, /Subagent 1/);
    assert.match(text, /Worktree Build Lock 대기/);
  } finally {
    close();
  }
});

test("ContextXRay computes Frozen Prefix, tool schemas, Pinned Context, skills, and 130k boundary", async () => {
  const { mod, dom, close } = await loadModules();
  try {
    assert.equal(mod.COMPACTION_BOUNDARY_TOKENS, 130000);
    const xray = mod.buildContextXRay({
      context: { usedTokens: 117000, windowTokens: 200000 },
      cache_read_input_tokens: 90000,
      input_tokens: 10000,
      breakdown: {
        frozenPrefix: 18000,
        toolSchemas: 9000,
        pinnedContext: 4000,
        skills: 6000,
        conversation: 80000,
      },
    });
    assert.equal(xray.estimated, false);
    assert.equal(xray.nearCompaction, true);
    assert.equal(xray.compactionPercent, 90);
    assert.equal(xray.segments.length, 5);

    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.ContextXRayPanel, {
      session: {
        usage: {
          context: { usedTokens: 117000, windowTokens: 200000 },
          breakdown: {
            frozenPrefix: 18000,
            toolSchemas: 9000,
            pinnedContext: 4000,
            skills: 6000,
            conversation: 80000,
          },
        },
      },
    });
    const text = rootEl.textContent ?? "";
    assert.match(text, /Frozen Prefix/);
    assert.match(text, /도구 스키마/);
    assert.match(text, /Pinned Context/);
    assert.match(text, /130,000|130k/);
  } finally {
    close();
  }
});
