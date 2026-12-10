import assert from "node:assert/strict";
import test from "node:test";
import { transcription } from "../../src/features/voice/transcription.ts";
test("partial text is replaced by final text in the draft, cancellation restores original, a stale callback cannot affect a later turn", () => {
  const values = [];
  const state = transcription((v) => values.push(v));
  state.start("a", "My note");
  state.receive({ id: "a", state: "listening", text: "app" });
  state.receive({ id: "a", state: "done", text: "apple" });
  assert.deepEqual(values, ["My note app", "My note apple"]);
  state.start("b", "New");
  state.receive({ id: "a", state: "done", text: "wrong" });
  state.receive({ id: "b", state: "listening", text: "try" });
  state.receive({ id: "b", state: "cancelled", text: "try" });
  assert.equal(values.at(-1), "New");
  assert.equal(state.active(), null);
});
