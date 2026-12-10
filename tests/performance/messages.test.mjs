import assert from "node:assert/strict";
import test from "node:test";
import {
  readOnce,
  reconcileMessages,
} from "../../desktop-ui/src/features/workspace/message-feed.ts";

test("an unchanged refresh retains all 500 objects; a new reply adds one reference and an edited rating replaces one", () => {
  const existing = Array.from({ length: 500 }, (_, i) => ({
    id: i + 1,
    text: "reply",
    role: "assistant",
    rating: "",
    feedback: "",
  }));
  assert.equal(reconcileMessages(existing, []), existing);
  assert.equal(reconcileMessages(existing, [{ ...existing[20] }]), existing);
  const fresh = { ...existing[0], id: 501 };
  const next = reconcileMessages(existing, [fresh]);
  assert.equal(next.length, 501);
  assert.equal(next.filter((m, i) => m !== existing[i]).length, 1);
  const rated = { ...existing[20], rating: "up" };
  const edits = reconcileMessages(next, [rated]);
  assert.equal(edits.filter((m, i) => m !== next[i]).length, 1);
  assert.equal(edits[20], rated);
});
test("simultaneous identical list reads share transport; a failed read is retryable", async () => {
  let calls = 0;
  let resume;
  const read = readOnce(async (key) => {
    calls++;
    const value = await new Promise((r) => {
      resume = r;
    });
    if (!value) throw Error(key);
    return value;
  });
  const first = read("thread:1");
  const second = read("thread:1");
  assert.equal(first, second);
  await Promise.resolve();
  resume(null);
  await assert.rejects(first, /thread:1/);
  assert.equal(calls, 1);
  const retry = read("thread:1");
  await Promise.resolve();
  resume(["result"]);
  assert.deepEqual(await retry, ["result"]);
  assert.equal(calls, 2);
});

test("consecutive workspace summary queries retain equal arrays and replace just the changed conversation out of forty", async () => {
  const { readSummaries } = await import("../../desktop-ui/src/features/workspace/message-feed.ts");
  let rows = Array.from({ length: 40 }, (_, id) => ({ id: String(id), title: `Thread ${id}` }));
  let calls = 0;
  const read = readSummaries(async () => {
    calls++;
    return structuredClone(rows);
  });
  const first = await read("threads");
  assert.equal(await read("threads"), first);
  rows = rows.map((r, i) => (i === 22 ? { ...r, title: "Renamed" } : r));
  const [next, overlap] = await Promise.all([read("threads"), read("threads")]);
  assert.equal(calls, 3);
  assert.equal(next, overlap);
  assert.equal(next.filter((r, i) => r !== first[i]).length, 1);
  rows = rows.slice().reverse();
  const reordered = await read("threads");
  assert.equal(reordered[0], next.at(-1));
});
test("same-value settings do not wake subscribers or send a cross-window invalidation", async (t) => {
  const { liveStore } = await import("../../desktop-ui/src/features/organizations/live-store.ts");
  const original = globalThis.BroadcastChannel;
  const notices = [];
  globalThis.BroadcastChannel = class {
    postMessage(v) {
      notices.push(v);
    }
    close() {}
  };
  t.after(() => {
    globalThis.BroadcastChannel = original;
  });
  let state = { theme: "dark" };
  const store = liveStore(
    {
      read: async () => structuredClone(state),
      update: async (f) => {
        state = f(structuredClone(state));
        return structuredClone(state);
      },
    },
    "performance-test",
  );
  let triggered = 0;
  const off = store.subscribe(() => {
    triggered++;
  });
  t.after(off);
  await new Promise((resolve) => setImmediate(resolve));
  const first = store.getSnapshot();
  const initial = triggered;
  await store.update((s) => ({ ...s }));
  assert.equal(store.getSnapshot(), first);
  assert.equal(triggered, initial);
  assert.equal(notices.length, 0);
  await store.update(() => ({ theme: "light" }));
  assert.equal(triggered, initial + 1);
  assert.equal(notices.length, 1);
});
