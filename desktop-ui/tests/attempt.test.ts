import assert from "node:assert/strict";
import test from "node:test";
import { attempt, attemptSync } from "../src/lib/attempt.ts";

test("attempt awaits asynchronous cleanup before returning a result or a handled error", async () => {
  const events: string[] = [];
  const after = async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    events.push("cleanup");
  };
  assert.equal(await attempt(() => 42, undefined, after), 42);
  events.push("success");
  assert.equal(
    await attempt(
      () => {
        throw Error("failure");
      },
      () => 0,
      after,
    ),
    0,
  );
  assert.deepEqual(events, ["cleanup", "success", "cleanup"]);
  assert.throws(
    () =>
      attemptSync(() => {
        throw Error("failure");
      }),
    /failure/,
  );
});
