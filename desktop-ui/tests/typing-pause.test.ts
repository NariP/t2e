import assert from "node:assert/strict";
import test from "node:test";
import { PREFETCH_DELAY, prefetcher } from "../src/lib/typing-pause.ts";

function fakeClock() {
  const timers = new Map<number, { run: () => void; delay: number }>();
  let next = 0;
  return {
    timers,
    set(run: () => void, delay: number) {
      timers.set(++next, { run, delay });
      return next;
    },
    clear(timer: unknown) {
      timers.delete(timer as number);
    },
    fire() {
      const due = [...timers.values()];
      timers.clear();
      for (const timer of due) timer.run();
    },
  };
}

test("typing looks up only after a pause, outside composition, once per text", () => {
  const clock = fakeClock();
  const sent: string[] = [];
  const lookup = prefetcher((text) => sent.push(text), clock);

  lookup.typed("n", false);
  lookup.typed("no", false);
  lookup.typed("notes ", false);
  assert.equal(clock.timers.size, 1, "each keystroke replaces the pending lookup");
  assert.equal([...clock.timers.values()][0].delay, PREFETCH_DELAY);
  assert.deepEqual(sent, [], "nothing is sent while typing continues");
  clock.fire();
  assert.deepEqual(sent, ["notes"]);

  lookup.typed("notes", false);
  assert.equal(clock.timers.size, 0, "the same text is not looked up again");

  lookup.typed("notes 열", true);
  assert.equal(clock.timers.size, 0, "composition waits");
  lookup.typed("notes 열어", false);
  clock.fire();
  assert.deepEqual(sent, ["notes", "notes 열어"]);

  lookup.typed("notes 열어 줘", false);
  lookup.typed("   ", false);
  assert.equal(clock.timers.size, 0, "clearing the field cancels the pending lookup");
  lookup.typed("other", false);
  lookup.stop();
  clock.fire();
  assert.deepEqual(sent, ["notes", "notes 열어"]);
});
