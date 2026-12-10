import assert from "node:assert/strict";
import test from "node:test";
import { modelLabel } from "../src/lib/model-tiers.ts";

test("Gemini slugs drop the effort suffix (effort is shown separately)", () => {
  assert.equal(modelLabel("gemini-4-neon-medium"), "Gemini 4 Neon");
  assert.equal(modelLabel("gemini-4-neon"), "Gemini 4 Neon");
  assert.equal(modelLabel("claude-fable-5-2"), "Fable 5.2");
});
