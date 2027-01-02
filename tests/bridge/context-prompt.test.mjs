import assert from "node:assert/strict";
import test from "node:test";
import { contextPrompt, skillNote } from "../../integrations/agent-bridge/context.ts";

const prompt = "The request the user sent";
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
  for (const added of [{ foundFiles }, { contextUpdate: "x" }])
    assert.equal(contextPrompt({ prompt: "/compact", command: true, ...added }), "/compact");
});

test("a request that starts with a path keeps its context and never reaches the runner slash first", () => {
  const path = "/home/fixture/work and nearby: find the file";
  const text = contextPrompt({
    prompt: path,
    command: false,
    contextUpdate: "## Scripts\n- build",
  });
  assert.ok(text.startsWith(`User request:\n${path}`));
  assert.ok(text.endsWith("## Scripts\n- build"));
});

test("a context update follows the user's request at the very end of the message", () => {
  const text = contextPrompt({ prompt, contextUpdate: "## Scripts\n- build" });
  assert.ok(text.startsWith(prompt));
  assert.ok(text.endsWith("## Scripts\n- build"));
  assert.match(text, /not a new request/);
});

test("tagged skills reach the runner as a JSON list after the request", () => {
  const skills = [
    { name: "code-review", insert: "/code-review" },
    { name: "simplify", insert: "/simplify" },
  ];
  const note = skillNote(skills);
  assert.match(note, /Requested skills \(JSON\): /u);
  assert.deepEqual(JSON.parse(note.split("(JSON): ")[1].split("\n")[0]), skills);
  assert.equal(skillNote([]), "");
  assert.equal(skillNote(undefined), "");
  const tagged = contextPrompt({ prompt: "check this /code-review then /simplify", skills });
  assert.ok(tagged.startsWith("check this /code-review then /simplify"));
  assert.ok(tagged.endsWith(note));
});

test("the tool notice goes in front of a continued Codex request only when it is due, in English, with the rules it keeps", () => {
  const config = { appTools: true, provider: "codex", resume: "t", prompt: "go" };
  assert.doesNotMatch(contextPrompt(config), /Current T2E tool notice/);
  assert.match(contextPrompt(config, { toolNotice: true }), /Current T2E tool notice/);
  const added = contextPrompt(config, { toolNotice: true }).slice(0, -config.prompt.length);
  assert.doesNotMatch(added, /[\uac00-\ud7a3]/u);
  for (const kept of [
    /session_inquiry operation=notify/u,
    /open_panel \{panel:"vault-add"\}/u,
    /envSecrets/u,
  ])
    assert.match(added, kept);
  assert.doesNotMatch(
    contextPrompt({ ...config, provider: "claude" }, { toolNotice: true }),
    /Current T2E tool notice/,
  );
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
