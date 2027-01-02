import assert from "node:assert/strict";
import { test } from "node:test";
import { createPollStore } from "../src/lib/poll-store.ts";
test("six panes share one request; unchanged snapshots retain identity; last unsubscribe stops polling", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  let resolve!: (value: number) => void;
  const store = createPollStore(
    0,
    () => {
      reads++;
      return new Promise<number>((r) => {
        resolve = r;
      });
    },
    () => 10,
  );
  const stops = Array.from({ length: 6 }, () => store.subscribe(() => {}));
  assert.equal(reads, 1);
  const pending = store.refresh();
  resolve(1);
  await pending;
  const snapshot = store.getSnapshot();
  const same = store.refresh();
  resolve(1);
  await same;
  assert.equal(store.getSnapshot(), snapshot);
  assert.equal(reads, 2);
  t.mock.timers.tick(10);
  assert.equal(reads, 3);
  resolve(1);
  await store.refresh();
  for (const stop of stops) stop();
  t.mock.timers.tick(30);
  assert.equal(reads, 3);
});
test("failed read keeps previous state and reports error, then recovers", async () => {
  let fail = true;
  const store = createPollStore(
    1,
    async () => {
      if (fail) throw Error("offline");
      return 2;
    },
    () => 1000,
  );
  await store.refresh();
  assert.equal(store.getSnapshot().data, 1);
  assert.equal(
    store.getSnapshot().error,
    "최신 내용을 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
  );
  fail = false;
  await store.refresh();
  assert.deepEqual(store.getSnapshot(), { data: 2, error: "" });
});

test("hidden changes coalesce until visibility returns and unsubscribe detaches", async () => {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
  let reads = 0;
  let signal = () => {};
  const store = createPollStore(
    0,
    async () => ++reads,
    () => 60000,
    false,
    {
      on: (changed) => {
        signal = changed;
        return () => {};
      },
      slow: () => 60000,
    },
  );
  const off = store.subscribe(() => {});
  try {
    await store.refresh();
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    for (let i = 0; i < 100; i++) signal();
    assert.equal(reads, 1);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(reads, 2);
    await store.refresh();
    signal();
    assert.equal(reads, 3);
    off();
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(reads, 3);
  } finally {
    if (reads !== 3) off();
    Reflect.deleteProperty(globalThis, "document");
  }
});
