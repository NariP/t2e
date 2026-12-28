import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { openThreadDueMeta, openThreadSourceLabel } from "../src/lib/open-threads.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function mountOpenThreads(items: unknown[], handlers: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "t2e-open-threads-"));
  try {
    const outFile = join(dir, "bundle.mjs");
    await build({
      stdin: {
        contents: `
          import React, { act } from "react";
          import { createRoot } from "react-dom/client";
          import { OpenThreadsCard, classifyOpenThreadDue } from "./src/components/today-workspace.tsx";
          export { classifyOpenThreadDue };
          export function mount(target, props) {
            const root = createRoot(target);
            act(() => {
              root.render(React.createElement(OpenThreadsCard, props));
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

    const mod = await import(pathToFileURL(outFile).href);
    const calls: string[] = [];
    const container = dom.window.document.getElementById("root")!;
    mod.mount(container, {
      items,
      onOpenSource: (item: { id: string }) => calls.push(`${handlers.open ?? "open"}:${item.id}`),
      onComplete: (item: { id: string }) =>
        calls.push(`${handlers.complete ?? "complete"}:${item.id}`),
      onArchive: (item: { id: string }) =>
        calls.push(`${handlers.archive ?? "archive"}:${item.id}`),
    });
    return {
      container,
      calls,
      classifyOpenThreadDue: mod.classifyOpenThreadDue as (
        v: string | null | undefined,
        now?: number,
      ) => string,
      close: () => dom.window.close(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("OpenThreadsCard renders due badges, source/routine navigation, and completion actions", async () => {
  const now = Date.parse("2026-12-12T10:00:00.000Z");
  const mounted = await mountOpenThreads([
    {
      id: "journal:1",
      org: "personal",
      sourceKind: "journal",
      sourceId: "1",
      sourceRef: "msg:#42",
      title: "Cancel renewal",
      dueAt: "2026-12-12",
      projectId: "proj-1",
      routineId: null,
    },
    {
      id: "notice:9",
      org: "work",
      sourceKind: "notice",
      sourceId: "9",
      sourceRef: "https://example.invalid/thread/9",
      title: "Reply to vendor quote",
      dueAt: "2026-12-10T08:00:00.000Z",
      projectId: null,
      routineId: null,
    },
    {
      id: "routine:r1",
      org: "personal",
      sourceKind: "routine",
      sourceId: "r1",
      sourceRef: "routine:#r1",
      title: "Morning follow-up",
      dueAt: "2026-12-15T09:00:00.000Z",
      projectId: "proj-1",
      routineId: "r1",
    },
  ]);

  try {
    assert.equal(mounted.classifyOpenThreadDue("2026-12-10T08:00:00.000Z", now), "overdue");
    assert.equal(mounted.classifyOpenThreadDue("2026-12-12T18:00:00.000Z", now), "soon");
    assert.equal(mounted.classifyOpenThreadDue("2026-12-15T09:00:00.000Z", now), "scheduled");
    assert.equal(mounted.classifyOpenThreadDue(null, now), "none");

    const text = mounted.container.textContent ?? "";
    assert.match(text, /Cancel renewal/);
    assert.match(text, /Reply to vendor quote/);
    assert.match(text, /Morning follow-up/);
    assert.match(text, /마감 지남/);
    assert.match(text, /msg:#42/);

    const buttons = [...mounted.container.querySelectorAll("button")];
    const openBtn = buttons.find(
      (b) => b.textContent?.includes("출처 열기") || b.textContent?.includes("루틴 열기"),
    );
    const completeBtn = buttons.find((b) => b.textContent?.includes("완료"));
    const archiveBtn = buttons.find((b) => b.textContent?.includes("보관"));
    assert.ok(openBtn);
    assert.ok(completeBtn);
    assert.ok(archiveBtn);
    openBtn.click();
    completeBtn.click();
    archiveBtn.click();
    assert.equal(mounted.calls.length, 3);
  } finally {
    mounted.close();
  }
});

test("open thread sources and due dates", () => {
  const run = (t: Text) => [
    ["journal", "notice", "routine", "mail"].map((k) => openThreadSourceLabel(t, k)),
    (["overdue", "soon", "scheduled"] as const).map((s) => openThreadDueMeta(t, s).label),
  ];
  assert.deepEqual(run(textFor("ko")), [
    ["할 일", "답장 필요", "리마인더", undefined],
    ["마감 지남", "마감 임박", "예정"],
  ]);
  assert.deepEqual(run(textFor("en")), [
    ["To-do", "Needs a reply", "Reminder", undefined],
    ["Overdue", "Due soon", "Scheduled"],
  ]);
});
