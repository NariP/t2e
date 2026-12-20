import assert from "node:assert/strict";
import { test } from "node:test";
import { contextPrompt, skillNote } from "../../integrations/agent-bridge/context.ts";

const skills = [
  { name: "code-review", insert: "/code-review" },
  { name: "simplify", insert: "/simplify" },
];

test("tagged skills reach the runner as a JSON list after the request", () => {
  const note = skillNote(skills);
  assert.match(note, /Requested skills \(JSON\): /u);
  assert.deepEqual(JSON.parse(note.split("(JSON): ")[1].split("\n")[0]), skills);
  assert.equal(skillNote([]), "");
  assert.equal(skillNote(undefined), "");
  const prompt = contextPrompt({ prompt: "check this /code-review then /simplify", skills });
  assert.ok(prompt.startsWith("check this /code-review then /simplify"));
  assert.ok(prompt.endsWith(note));
});

test("a leading runner command is passed through untouched", () => {
  assert.equal(contextPrompt({ prompt: "/compact", skills }), "/compact");
});
