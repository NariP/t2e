import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildUi as build } from "../../tests/support/ui.mjs";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadJournalHelpers() {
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
  });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });

  const dir = mkdtempSync(join(tmpdir(), "t2e-journal-filters-"));
  try {
    const outFile = join(dir, "bundle.mjs");
    await build({
      stdin: {
        contents: `
          export {
            filterEntriesByMemoryScope,
            resolveEntryNamespace,
            resolveEntryScopeKind,
            resolveEntrySourceRef,
          } from "./src/components/journal-panel.tsx";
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
    return { mod, close: () => dom.window.close() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("journal memory scope, namespace, and sourceRef fallbacks and filters work consistently", async () => {
  const { mod, close } = await loadJournalHelpers();
  try {
    const legacyPersonal = {
      id: "1",
      org: "personal",
      projectId: "",
      date: "2026-12-12",
      kind: "todo",
      title: "Personal fallback",
      content: "",
      done: false,
      source: { sessionId: "s-1", messageId: "42" },
    };
    const explicitDoNot = {
      id: "2",
      org: "company",
      projectId: "p-1",
      date: "2026-12-12",
      kind: "todo",
      title: "Never force push",
      content: "",
      done: false,
      scopeKind: "person",
      namespace: "do_not",
      sourceRef: "msg:#88",
    };
    const preferenceEntry = {
      id: "3",
      org: "company",
      projectId: "p-1",
      date: "2026-12-12",
      kind: "journal",
      title: "Concise replies",
      content: "",
      done: false,
      namespace: "preference",
      sourceUrl: "https://example.invalid/doc/3",
    };

    assert.equal(mod.resolveEntryScopeKind(legacyPersonal), "personal");
    assert.equal(mod.resolveEntryNamespace(legacyPersonal), "fact");
    assert.equal(mod.resolveEntrySourceRef(legacyPersonal), "msg:#42");

    assert.equal(mod.resolveEntryScopeKind(explicitDoNot), "person");
    assert.equal(mod.resolveEntryNamespace(explicitDoNot), "do_not");
    assert.equal(mod.resolveEntrySourceRef(explicitDoNot), "msg:#88");

    assert.equal(mod.resolveEntryScopeKind(preferenceEntry), "project");
    assert.equal(mod.resolveEntryNamespace(preferenceEntry), "preference");
    assert.equal(mod.resolveEntrySourceRef(preferenceEntry), "https://example.invalid/doc/3");

    const entries = [legacyPersonal, explicitDoNot, preferenceEntry];
    assert.deepEqual(
      mod.filterEntriesByMemoryScope(entries, "person", "all").map((e: { id: string }) => e.id),
      ["2"],
    );
    assert.deepEqual(
      mod.filterEntriesByMemoryScope(entries, "all", "preference").map((e: { id: string }) => e.id),
      ["3"],
    );
    assert.deepEqual(
      mod.filterEntriesByMemoryScope(entries, "all", "all").map((e: { id: string }) => e.id),
      ["1", "2", "3"],
    );
  } finally {
    close();
  }
});
