import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildUi as build } from "../../tests/support/ui.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadPart1() {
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

  const dir = mkdtempSync(join(tmpdir(), "t2e-p1-part1-"));
  try {
    const outFile = join(dir, "bundle.mjs");
    await build({
      stdin: {
        contents: `
          import React, { act } from "react";
          import { createRoot } from "react-dom/client";
          export {
            AgentSettledChip,
            WHEN_BUSY_OPTIONS,
            resolveAgentSettledState,
            resolveRoutineWhenBusy,
          } from "./src/components/routines-panel.tsx";
          export {
            SoulChangeNoticeBanner,
            normalizeSoulChangeNotice,
          } from "./src/components/bot-settings.tsx";
          export {
            InterruptedWorkBanner,
            extractInterruptedWorkForThread,
          } from "./src/components/session-banners.tsx";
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

test("routine whenBusy options and agent_settled indicator resolve all states", async () => {
  const { mod, dom, close } = await loadPart1();
  try {
    assert.deepEqual(
      mod.WHEN_BUSY_OPTIONS.map((o: { value: string }) => o.value),
      ["queue", "skip", "reject"],
    );
    assert.equal(mod.resolveRoutineWhenBusy({ whenBusy: "reject" }), "reject");
    assert.equal(mod.resolveRoutineWhenBusy({ whenBusy: "skip" }), "skip");
    assert.equal(mod.resolveRoutineWhenBusy({}), "queue");

    assert.equal(mod.resolveAgentSettledState({ agentSettled: true }), "settled");
    assert.equal(mod.resolveAgentSettledState({ lastStatus: "waiting" }), "pending_user");
    assert.equal(mod.resolveAgentSettledState({ lastStatus: "running" }), "running");

    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.AgentSettledChip, { state: "settled" });
    assert.match(rootEl.textContent ?? "", /agent_settled|정리 완료/);
  } finally {
    close();
  }
});

test("SoulChangeNoticeBanner shows before_rev -> after_rev, diff_summary, and actions", async () => {
  const { mod, dom, close } = await loadPart1();
  try {
    const notice = mod.normalizeSoulChangeNotice({
      id: "sc-1",
      before_rev: 2,
      after_rev: 3,
      diff_summary: "Added release checklist verification step",
      acknowledged: false,
    });
    assert.ok(notice);
    assert.equal(notice.beforeRev, 2);
    assert.equal(notice.afterRev, 3);
    assert.equal(mod.normalizeSoulChangeNotice({ id: "sc-2", acknowledged: true }), null);

    const events: string[] = [];
    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.SoulChangeNoticeBanner, {
      notice,
      onViewDiff: () => events.push("view"),
      onAcknowledge: () => events.push("ack"),
    });
    const text = rootEl.textContent ?? "";
    assert.match(text, /봇이 SOUL을 수정했습니다/);
    assert.match(text, /v2 → v3/);
    assert.match(text, /Added release checklist verification step/);

    const buttons = [...rootEl.querySelectorAll("button")];
    buttons.find((b) => b.textContent?.includes("변경 보기"))?.click();
    buttons.find((b) => b.textContent?.includes("확인"))?.click();
    assert.deepEqual(events, ["view", "ack"]);
  } finally {
    close();
  }
});

test("InterruptedWorkBanner displays interrupted jobs and supports dismiss/acknowledge", async () => {
  const { mod, dom, close } = await loadPart1();
  try {
    const items = mod.extractInterruptedWorkForThread(
      {
        id: "thr-1",
        activities: [
          {
            text: "cargo test --lib",
            detail: "t2e:job:interrupted:2026-12-12T08:30:00Z",
          },
        ],
        interrupted_work_for_thread: [
          {
            id: "job-9",
            job_label: "Nightly build check",
            interrupted_at: "2026-12-12T09:00:00Z",
          },
        ],
      },
      undefined,
    );
    assert.equal(items.length, 2);
    const dismissed: string[] = [];
    const rootEl = dom.window.document.getElementById("root")!;
    mod.renderInto(rootEl, mod.InterruptedWorkBanner, {
      items,
      onDismiss: (item: { id: string }) => dismissed.push(item.id),
      onAcknowledgeAll: () => dismissed.push("all"),
    });
    const text = rootEl.textContent ?? "";
    assert.match(text, /Nightly build check/);
    assert.match(text, /cargo test --lib/);

    const buttons = [...rootEl.querySelectorAll("button")];
    buttons.find((b) => b.textContent?.includes("모두 확인"))?.click();
    assert.deepEqual(dismissed, ["all"]);
  } finally {
    close();
  }
});
