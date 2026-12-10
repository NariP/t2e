import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";
const folder = new URL("../fixtures/bot-evals/", import.meta.url);
for (const name of (await readdir(folder)).filter((f) => f.endsWith(".json")).sort()) {
  const scenario = JSON.parse(await readFile(new URL(name, folder), "utf8"));
  test(`bot rules replay: ${scenario.name}`, async (t) => {
    const host = await makeWorkspaceHost(t);
    const act = (request) => host.invoke("workspace_mutate", { request });
    const { id: bot } = await act({ kind: "newBot", org: "personal", name: "Evaluator" });
    const { id } = await act({ kind: "newThread", space: bot, title: scenario.name });
    if (scenario.memory) await act({ kind: "botMemory", id: bot, text: scenario.memory });
    for (const row of scenario.history)
      await act({ kind: "localExchange", id, text: row.user, answer: row.assistant });
    const tools = JSON.parse(
      JSON.stringify(scenario.tools ?? []).replaceAll('"$bot"', JSON.stringify(bot)),
    );
    const turn = await host.invoke("fixture_bot_turn", {
      turn: { id, text: scenario.request, request: randomUUID() },
      reply: scenario.modelReply,
      tools,
      expectedPrompt: scenario.expectedPrompt,
    });
    assert.deepEqual(
      turn.tools.filter((result) => result?.error),
      [],
    );
    const messages = await host.invoke("workspace_query", { request: { kind: "messages", id } });
    assert.ok(messages.at(-1).text.includes(scenario.expectedReply));
    const decisions = await host.invoke("workspace_query", {
      request: { kind: "pendingDecisions", org: "personal", thread: id },
    });
    assert.equal(decisions.length, scenario.expectedPending);
    const details = await host.invoke("today_control", {
      organization: "personal",
      action: { kind: "bot", operation: { kind: "details", bot } },
    });
    assert.equal(details.memory, scenario.expectedMemory);
    assert.equal(details.definition.name, "Evaluator");
    const changes = await host.invoke("today_control", {
      organization: "personal",
      action: { kind: "bot", operation: { kind: "proposals" } },
    });
    assert.equal(changes.length, scenario.expectedDefinitions ?? 0);
    assert.equal(
      host.calls.filter((c) => c.command === "run_artifact_action" || c.command === "workspace_run")
        .length,
      0,
    );
  });
}
