import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleUi, mountDesktop } from "../../tests/support/ui.mjs";

const bundle = bundleUi(
  `
    import {
      filterEntriesByMemoryScope,
      resolveEntryNamespace,
      resolveEntryScopeKind,
      resolveEntrySourceRef,
    } from "./components/journal-panel";
    window.mod = {
      filterEntriesByMemoryScope,
      resolveEntryNamespace,
      resolveEntryScopeKind,
      resolveEntrySourceRef,
    };
  `,
  { development: true },
);

test("journal memory scope, namespace, and sourceRef fallbacks and filters work consistently", async (t) => {
  const view = mountDesktop(await bundle, { invoke: async () => null });
  t.after(() => view.close());
  const { mod } = view.doc.defaultView;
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
});
