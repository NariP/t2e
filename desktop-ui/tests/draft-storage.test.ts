import assert from "node:assert/strict";
import test from "node:test";
import { clearDraft, flushDrafts, readDraft, saveDraft } from "../src/lib/draft-storage.ts";
test("coalesces typing and never restores an already sent draft", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const values = new Map<string, string>();
  let writes = 0;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes++;
        values.set(key, value);
      },
      removeItem: (key: string) => {
        writes++;
        values.delete(key);
      },
    },
  });
  for (let i = 0; i < 60; i++) saveDraft("session-a", "hi".repeat(i + 1));
  assert.equal(writes, 0);
  assert.equal(readDraft("session-a"), "hi".repeat(60));
  t.mock.timers.tick(300);
  assert.equal(writes, 0);
  saveDraft("session-a", "continued");
  t.mock.timers.tick(1199);
  assert.equal(writes, 0);
  t.mock.timers.tick(1);
  assert.equal(writes, 1);
  saveDraft("session-a", "flush");
  flushDrafts();
  assert.equal(writes, 2);
  saveDraft("session-a", "must not reappear");
  clearDraft("session-a");
  assert.equal(writes, 3);
  saveDraft("session-b", "other session");
  flushDrafts();
  const written = writes;
  t.mock.timers.tick(300);
  assert.equal(writes, written);
  assert.equal(readDraft("session-a"), null);
  assert.equal(readDraft("session-b"), "other session");
});

test("draft subscriptions isolate keys and trimmed presence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div></div>");
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import("react-dom/client");

  const { createElement, act } = await import("react");
  const store = await import("../src/lib/draft-storage.ts");
  const root = createRoot(document.body);
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  const seen: string[] = [];
  const presence: boolean[] = [];
  function Reader({ id }: { id: string }) {
    seen.push(id + store.useDraftText(id));
    return null;
  }
  function Presence() {
    presence.push(store.useHasDraft("a"));
    return null;
  }
  await act(() =>
    root.render([
      createElement(Reader, { id: "a", key: "a" }),
      createElement(Reader, { id: "b", key: "b" }),
      createElement(Presence, { key: "has" }),
    ]),
  );
  await act(() => saveDraft("a", "  "));
  assert.deepEqual(presence, [false]);
  await act(() => saveDraft("a", "x"));
  await act(() => store.updateDraft("a", (v) => `${v}y`));
  await act(() => saveDraft("a", "xy"));
  await act(() => saveDraft("a", "z".repeat(50)));
  await act(() => clearDraft("a"));
  assert.deepEqual(seen, ["a", "b", "a  ", "ax", "axy", `a${"z".repeat(50)}`, "a"]);
  assert.deepEqual(presence, [false, true, false]);
});
