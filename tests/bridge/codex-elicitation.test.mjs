import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { spawnGroup } from "../support/processes.mjs";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));

const elicitation = (params) => ({
  method: "mcpServer/elicitation/request",
  params: { serverName: "tracker", _meta: null, ...params },
});
const confirm = elicitation({
  mode: "form",
  message: "Allow tracker to create a pull request?",
  requestedSchema: { type: "object", properties: {} },
});

async function run(t, sequence, answer) {
  const root = mkdtempSync(join(tmpdir(), "t2e-elicitation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const codexPath = join(root, "codex");
  writeFileSync(codexPath, `#!/bin/sh\nexec "${process.execPath}" "${fake}" codex "$@"\n`, {
    mode: 0o755,
  });
  const child = spawnGroup(t, process.execPath, [bridge], {
    cwd: root,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 20000,
    env: isolatedEnv({
      home: root,
      extra: { T2E_PROFILE_ROOT: root, FAKE_DIR: root, FAKE_SEQUENCE: JSON.stringify(sequence) },
    }),
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    type: "start",
    provider: "codex",
    sessionId: "elicitation-test",
    cwd: root,
    prompt: "fixture",
    context: "",
    permissionMode: "ask",
    codexPath,
    codexStorageRoot: join(root, "storage"),
    devServerRoot: join(root, "servers"),
  });
  const cards = [];
  for await (const line of createInterface({ input: child.stdout })) {
    const event = JSON.parse(line);
    if (event.type === "approval") {
      cards.push(event);
      send({ type: "answer", id: event.id, ...answer(event) });
    }
    if (event.type === "done") {
      assert.equal(event.status, "completed", event.error);
      const results = readFileSync(join(root, "codex.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row))
        .filter((row) => "sequenceResult" in row)
        .map((row) => row.result);
      return { cards, results };
    }
  }
  assert.fail("bridge closed before the run finished");
}

test("a connector confirmation from Codex becomes an approval card and follows the answer", async (t) => {
  const allowed = await run(t, [confirm], () => ({ allow: true }));
  assert.equal(allowed.cards.length, 1);
  assert.equal(allowed.cards[0].kind, "permission");
  assert.match(JSON.stringify(allowed.cards[0]), /tracker/);
  assert.match(JSON.stringify(allowed.cards[0]), /create a pull request/);
  assert.deepEqual(allowed.results, [{ action: "accept", content: {}, _meta: null }]);

  const declined = await run(t, [confirm], () => ({ allow: false }));
  assert.deepEqual(declined.results, [{ action: "decline", content: null, _meta: null }]);
});

test("a connector form from Codex becomes a question card and returns typed answers", async (t) => {
  const form = elicitation({
    mode: "form",
    message: "Pick the release settings",
    requestedSchema: {
      type: "object",
      properties: {
        channel: { type: "string", title: "Channel", enum: ["beta", "stable"] },
        notify: { type: "boolean", title: "Notify the team" },
        retries: { type: "integer", title: "Retries" },
      },
      required: ["channel"],
    },
  });
  const { cards, results } = await run(t, [form], () => ({
    allow: true,
    answers: { channel: "stable", notify: "true", retries: "3" },
  }));
  assert.equal(cards[0].kind, "question");
  assert.deepEqual(
    cards[0].questions.map((q) => [q.id, q.question, (q.options ?? []).map((o) => o.label)]),
    [
      ["channel", "Channel", ["beta", "stable"]],
      ["notify", "Notify the team", ["true", "false"]],
      ["retries", "Retries", []],
    ],
  );
  assert.deepEqual(results, [
    { action: "accept", content: { channel: "stable", notify: true, retries: 3 }, _meta: null },
  ]);
});

test("a connector request with a link shows the address before it is accepted", async (t) => {
  const link = elicitation({
    mode: "url",
    message: "Finish sign-in",
    url: "https://tracker.example/verify",
    elicitationId: "e1",
  });
  const { cards, results } = await run(t, [link], () => ({ allow: true }));
  assert.match(JSON.stringify(cards[0]), /tracker\.example\/verify/);
  assert.deepEqual(results, [{ action: "accept", content: null, _meta: null }]);
});

test("Boolean replies match a complete affirmative word in either language", async (t) => {
  const { answerElicitation } = await import(
    "../../integrations/agent-bridge/codex-elicitation.ts"
  );
  const { showIn } = await import("../../integrations/agent-bridge/language.ts");
  t.after(() => showIn("en"));
  for (const lang of ["ko", "en"]) {
    showIn(lang);
    for (const answer of ["예", "네", " YES ", "y", "true", "네이버", "yesterday", "no"]) {
      const response = await answerElicitation(
        async () => ({ allow: true, answers: { ok: answer } }),
        { requestedSchema: { properties: { ok: { type: "boolean" } } } },
      );
      assert.equal(response.content.ok, ["예", "네", " YES ", "y", "true"].includes(answer));
    }
  }
});
