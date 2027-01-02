import assert from "node:assert/strict";
import { test } from "node:test";
import { launchFake } from "./fixtures/scripted-run.mjs";

const path = "/home/fixture/work and nearby folders: find the /code-review file";

for (const kind of ["claude", "codex", "gemini"])
  test(`${kind} receives a request that starts with a path together with its context`, async (t) => {
    const run = launchFake(t, {
      kind,
      env: { FAKE_MODE: "complete" },
      config: { prompt: path, command: false, contextUpdate: "## Scripts\n- build" },
    });
    const done = await run.done();
    assert.equal(done.status, "completed", done.error);
    assert.ok(run.events.some((event) => event.type === "context_received"));
    const received = JSON.stringify(run.records());
    assert.ok(received.includes(path));
    assert.ok(received.includes("- build"));
  });

test("Codex names the command it declines", async (t) => {
  const run = launchFake(t, {
    kind: "codex",
    env: { FAKE_MODE: "complete" },
    config: { prompt: "/code-review the parser", command: true },
  });
  const done = await run.done();
  assert.equal(done.status, "failed");
  assert.match(done.error, /Codex can't run \/code-review here\./);
});
