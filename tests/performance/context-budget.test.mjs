import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fixedRules, offer } from "../../integrations/agent-bridge/app-tools.ts";
import { CONTEXT_BUDGET_TOKENS } from "../../integrations/agent-bridge/context-budget.ts";
import { composeFullContext } from "../../integrations/agent-bridge/context.ts";
import { runApi, runApiLoop } from "../../integrations/agent-bridge/run-api.ts";
import { runners } from "../../integrations/agent-bridge/runners.ts";

const api = { protocol: "anthropic-api", model: "fixture", baseUrl: "https://fixture.invalid" };

test("all runner defaults specify the same absolute token budget", () => {
  assert.equal(CONTEXT_BUDGET_TOKENS, 130_000);
  assert.deepEqual(runners.claude.compaction.env({}), {
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: "130000",
  });
  assert.deepEqual(runners.codex.compaction.args(), [
    "-c",
    "model_auto_compact_token_limit=130000",
  ]);
  assert.deepEqual(runners.gemini.compaction.env({}), { AGY_CLI_AUTO_COMPACT_OVERRIDE: "130000" });
});

test("the API loop archives older images only on a crossing of 130000 last-request tokens", async (t) => {
  const totals = [129_999, 130_000, 130_001, 129_999, 130_001];
  const images = [];
  const contexts = [];
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const turn = images.length;
    const messages = JSON.parse(body).messages;
    const blocks = messages
      .flatMap((m) => m.content)
      .flatMap((part) => (part.type === "tool_result" ? part.content : [part]));
    images.push(blocks.filter((part) => part.type === "image").map((part) => part.source.data));
    if (turn === totals.length) return Response.json({ content: [], stop_reason: "end_turn" });
    return Response.json({
      content: [{ type: "tool_use", name: "snapshot", id: `call-${turn}`, input: { turn } }],
      stop_reason: "tool_use",
      usage: {
        input_tokens: totals[turn] - 30_000,
        cache_read_input_tokens: 20_000,
        cache_creation_input_tokens: 10_000,
        output_tokens: 500,
      },
    });
  });
  const result = await runApiLoop({
    api,
    runId: "budget",
    system: "fixture",
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
        ],
      },
    ],
    tools: [{ name: "snapshot", description: "fixture", inputSchema: { type: "object" } }],
    async callTool(_, { turn }) {
      const data = Buffer.from([turn + 1]).toString("base64");
      return { content: [{ type: "image", mimeType: "image/png", data }] };
    },
    signal: new AbortController().signal,
    emit(event) {
      if (event.type === "usage") contexts.push(event.data.context.usedTokens);
    },
  });
  assert.equal(result.status, "completed", result.error);
  assert.deepEqual(contexts, [...totals, 0]);
  assert.deepEqual(images, [
    ["AA=="],
    ["AA==", "AQ=="],
    ["Ag=="],
    ["Ag==", "Aw=="],
    ["Ag==", "Aw==", "BA=="],
    ["BQ=="],
  ]);
});

for (const protocol of ["anthropic-api", "openai-compatible"]) {
  test(`${protocol} keeps tool definitions and system rules byte-identical before changing turn data`, async (t) => {
    const declarations = JSON.parse(
      await readFile(
        new URL("../../src-tauri/declarations/core-tools.json", import.meta.url),
        "utf8",
      ),
    );
    offer(
      declarations.map((tool) => tool.name),
      declarations,
    );
    t.after(() => offer());
    const bodies = [];
    t.mock.method(globalThis, "fetch", async (_, { body }) => {
      bodies.push(Buffer.from(body));
      return Response.json({
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      });
    });
    const prefixes = [];
    for (const [time, event] of [
      ["09:00", "요청 접수"],
      ["14:15", "검토 완료"],
    ]) {
      const config = {
        api: { ...api, protocol },
        appTools: true,
        context: "프로젝트 시스템 규칙",
        prompt: "진행 상황을 알려 줘",
        contextUpdate: `시각 ${time}\n최근 이벤트 ${event}`,
      };
      const system = composeFullContext(config);
      const rules = fixedRules(config);
      assert.ok(rules.length > 0 && system.includes(rules));
      await runApi({
        config,
        fullContext: () => system,
        runAbort: new AbortController(),
        emit() {},
        finish(status, error) {
          assert.equal(status, "completed", error);
        },
      });
      const body = bodies.at(-1);
      const boundary = body.indexOf('{"role":"user"');
      assert.ok(boundary > 0);
      const prefix = body.subarray(0, boundary);
      const { tools, messages } = JSON.parse(body);
      const tool = tools[0].function ?? tools[0];
      assert.equal(tool.name, "t2e");
      assert.ok((tool.parameters ?? tool.input_schema).properties.action.enum.includes("wait_for"));
      assert.ok(prefix.includes(JSON.stringify(tools)));
      assert.ok(prefix.includes(JSON.stringify(system)));
      assert.ok(messages.at(-1).content[0].text.endsWith(config.contextUpdate));
      prefixes.push(prefix);
    }
    assert.equal(bodies.length, 2);
    assert.ok(prefixes[0].equals(prefixes[1]), "static request prefix changed");
    t.diagnostic(`${prefixes[0].length} identical prefix bytes`);
  });
}
