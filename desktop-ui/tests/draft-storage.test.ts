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
  for (let i = 0; i < 60; i++) saveDraft("session-a", "안녕".repeat(i + 1));
  assert.equal(writes, 0);
  assert.equal(readDraft("session-a"), "안녕".repeat(60));
  flushDrafts();
  assert.equal(writes, 1);
  saveDraft("session-a", "must not reappear");
  clearDraft("session-a");
  saveDraft("session-b", "other session");
  flushDrafts();
  const written = writes;
  t.mock.timers.tick(300);
  assert.equal(writes, written);
  assert.equal(readDraft("session-a"), null);
  assert.equal(readDraft("session-b"), "other session");
});
