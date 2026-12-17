import assert from "node:assert/strict";
import test from "node:test";
import { geminiEvents } from "../../integrations/agent-bridge/gemini.ts";

const step = (step_index, text_delta) =>
  JSON.stringify({
    event: "step_update",
    step_update: { step_type: "agent_response", step_index, text_delta },
  });
const result = (response) =>
  JSON.stringify({ event: "result", result: { status: "SUCCESS", response } });

function replay(lines) {
  const state = {};
  const parts = new Map();
  for (const event of lines.flatMap((line) => geminiEvents(line, state)))
    if (event.type === "message" || event.type === "result")
      parts.set(event.id ?? event.type, event.text);
  return [...parts.values()];
}

test("the closing copy of a reply is ignored once its steps arrived, whatever its spacing", () => {
  const steps = [step(1, "First "), step(1, "step."), step(4, "Second step.")];
  for (const copy of ["First step.\nSecond step.", "First step.\n\nSecond step.", "Second step."])
    assert.deepEqual(replay([...steps, result(copy)]), ["First step.", "Second step."]);
});

test("the closing reply is used when no step carried text", () => {
  assert.deepEqual(replay([step(1, " "), result("Only reply")]), ["Only reply"]);
});
