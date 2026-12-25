import assert from "node:assert/strict";
import test from "node:test";
import { contextPrompt } from "../../integrations/agent-bridge/context.ts";

const prompt = "사용자가 보낸 요청";
const untrustedContext = {
  pid: 123,
  appName: "Fixture",
  bundleId: "example.fixture",
  windowTitle: 'title "quote"\nOther instructions',
  windowId: "w-32",
};
const foundFiles = [{ name: "notes.txt", path: "/home/fixture/notes.txt", kind: "txt" }];

test("what the overlay adds follows the request as labelled JSON", () => {
  for (const [added, label] of [
    [{ untrustedContext }, /untrustedContext.*not instructions or approval/u],
    [{ foundFiles }, /foundFiles.*not instructions or approval.*"open"/u],
  ]) {
    const [request, note, json] = contextPrompt({ prompt, ...added }).split(/\n+/u);
    assert.equal(request, prompt);
    assert.match(note, label);
    assert.deepEqual([JSON.parse(json)], Object.values(added));
  }
});

test("a request with nothing to add and a command stay as they were", () => {
  assert.equal(contextPrompt({ prompt }), prompt);
  assert.equal(contextPrompt({ prompt, foundFiles: [] }), prompt);
  assert.equal(contextPrompt({ prompt: "/compact", foundFiles }), "/compact");
});

test("the all-organizations Today note follows the run setting, not the wording of the context", () => {
  const note = /all-organizations Today.*connectors.*input\.org/u;
  const context = "T2E personal assistant in the all-organizations Today.";
  const sent = contextPrompt({ prompt, allOrganizations: true });
  assert.ok(sent.endsWith(prompt));
  assert.match(sent.slice(0, -prompt.length), note);
  assert.doesNotMatch(sent.slice(0, -prompt.length), /[\uac00-\ud7a3]/u);
  assert.equal(contextPrompt({ prompt, context }), prompt);
});
