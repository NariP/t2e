import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { showIn } from "../../integrations/agent-bridge/language.ts";
import { apiEndpoint, runApiLoop } from "../../integrations/agent-bridge/run-api.ts";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { killGroup } from "../support/processes.mjs";
import { declared } from "./fixtures/scripted-run.mjs";

async function serve(t, replies) {
  const requests = [];
  const arrivals = new EventEmitter();
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ url: request.url, headers: request.headers, body: JSON.parse(body) });
    arrivals.emit("request");
    const reply = replies[requests.length - 1];
    if (reply === "hang") return;
    if (reply.redirect) return response.writeHead(307, { location: reply.redirect }).end();
    response.writeHead(reply.status ?? 200, { "content-type": "application/json" });
    response.end(typeof reply.raw === "string" ? reply.raw : JSON.stringify(reply.body ?? reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const received = async () => {
    if (!requests.length) await once(arrivals, "request");
  };
  return { requests, received, url: `http://127.0.0.1:${server.address().port}` };
}

const tools = [{ name: "lookup", description: "Find a record", inputSchema: { type: "object" } }];
const user = (text) => [{ role: "user", content: [{ type: "text", text }] }];
const openai = (message, usage, finish_reason = message.tool_calls ? "tool_calls" : "stop") => ({
  model: "local-model",
  choices: [{ message: { role: "assistant", ...message }, finish_reason }],
  usage,
});
const call = (id, args) => ({
  id,
  type: "function",
  function: { name: "lookup", arguments: args },
});
const claude = (content, usage, stop_reason = "end_turn") => ({
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content,
  stop_reason,
  usage,
});

function loop(api, overrides = {}) {
  const events = [];
  const calls = [];
  const run = runApiLoop({
    api,
    runId: "run-1",
    system: "Be brief",
    messages: user("Find it"),
    tools,
    callTool: async (name, input) => {
      calls.push([name, input]);
      return { content: [{ type: "text", text: `result ${calls.length}` }] };
    },
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    ...overrides,
  });
  return { run, events, calls };
}

test("an OpenAI-compatible local server runs tools over several turns with exact usage", async (t) => {
  const replies = [
    openai(
      { content: "Looking", tool_calls: [call("c1", '{"id":1}'), call("c2", "{broken")] },
      { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } },
    ),
    openai(
      { content: null, tool_calls: [{ ...call("", '{"id":2}'), id: undefined }] },
      { prompt_tokens: 150, completion_tokens: 5 },
      "stop",
    ),
    openai(
      { content: "Found" },
      { prompt_tokens: 180, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 150 } },
    ),
  ];
  const server = await serve(t, replies);
  const { run, calls } = loop({
    protocol: "openai-compatible",
    baseUrl: `${server.url}/v1/`,
    model: "local-model",
  });
  const result = await run;
  assert.equal(result.status, "completed");
  assert.equal(result.text, "Found");
  assert.deepEqual(calls, [
    ["lookup", { id: 1 }],
    ["lookup", { id: 2 }],
  ]);
  assert.deepEqual(result.usage, {
    inputTokens: 240,
    outputTokens: 18,
    cacheReadTokens: 190,
    cacheWriteTokens: 0,
  });
  const [first, second, third] = server.requests;
  assert.equal(first.url, "/v1/chat/completions");
  assert.equal(first.headers.authorization, undefined);
  assert.deepEqual(first.body.messages, [
    { role: "system", content: "Be brief" },
    { role: "user", content: [{ type: "text", text: "Find it" }] },
  ]);
  assert.deepEqual(first.body.tools, [
    {
      type: "function",
      function: { name: "lookup", description: "Find a record", parameters: { type: "object" } },
    },
  ]);
  const [assistant, ok, broken] = second.body.messages.slice(2);
  assert.deepEqual(
    assistant.tool_calls.map((item) => item.id),
    ["c1", "c2"],
  );
  assert.deepEqual(ok, { role: "tool", tool_call_id: "c1", content: "result 1" });
  assert.equal(broken.tool_call_id, "c2");
  assert.match(broken.content, /JSON/);
  assert.equal(assistant.tool_calls[1].function.arguments, "{}");
  const generated = third.body.messages.at(-2).tool_calls[0].id;
  assert.ok(generated);
  assert.equal(third.body.messages.at(-1).tool_call_id, generated);
  assert.deepEqual(third.body.messages.slice(0, 5), second.body.messages);
});

test("the Anthropic API keeps reply blocks unchanged, returns all results together and reports cache usage", async (t) => {
  const content = [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "tool_use", id: "t1", name: "lookup", input: { id: 1 } },
    { type: "tool_use", id: "t2", name: "lookup", input: { id: 2 } },
  ];
  const server = await serve(t, [
    claude(
      content,
      {
        input_tokens: 20,
        output_tokens: 30,
        cache_read_input_tokens: 500,
        cache_creation_input_tokens: 80,
      },
      "tool_use",
    ),
    claude([{ type: "text", text: "part" }], { input_tokens: 1, output_tokens: 1 }, "pause_turn"),
    claude([{ type: "text", text: "Found" }], {
      input_tokens: 5,
      output_tokens: 6,
      cache_read_input_tokens: 600,
    }),
  ]);
  const { run, events } = loop({
    protocol: "anthropic-api",
    baseUrl: server.url,
    model: "claude-opus-5-5",
    apiKey: "synthetic",
    effort: "high",
  });
  const result = await run;
  assert.equal(result.status, "completed");
  assert.deepEqual(result.usage, {
    inputTokens: 26,
    outputTokens: 37,
    cacheReadTokens: 1100,
    cacheWriteTokens: 80,
  });
  const [first, second, third] = server.requests;
  assert.equal(first.url, "/v1/messages");
  assert.equal(first.headers["x-api-key"], "synthetic");
  assert.ok(first.headers["anthropic-version"]);
  assert.deepEqual(first.body.cache_control, { type: "ephemeral" });
  assert.deepEqual(first.body.output_config, { effort: "high" });
  assert.equal(first.body.system, "Be brief");
  assert.equal(first.body.tools[0].input_schema.type, "object");
  for (const removed of ["temperature", "top_p", "top_k", "thinking"])
    assert.ok(!(removed in first.body), removed);
  assert.deepEqual(second.body.messages[1], { role: "assistant", content });
  assert.deepEqual(
    second.body.messages[2].content.map((block) => [block.type, block.tool_use_id]),
    [
      ["tool_result", "t1"],
      ["tool_result", "t2"],
    ],
  );
  assert.equal(third.body.messages.at(-1).role, "assistant");
  const usage = events.filter((event) => event.type === "usage").at(-1).data;
  assert.equal(usage.context.usedTokens, 605);
});

test("checkpoints follow every model reply and tool step and repeat exactly for the same run", async (t) => {
  const once = async () => {
    const server = await serve(t, [
      claude([{ type: "tool_use", id: "t1", name: "lookup", input: {} }], {}, "tool_use"),
      claude([{ type: "text", text: "Done" }], {}),
    ]);
    const { run, events } = loop({
      protocol: "anthropic-api",
      baseUrl: server.url,
      model: "m",
    });
    await run;
    return events.filter((event) => event.type === "checkpoint");
  };
  const first = await once();
  assert.deepEqual(
    first.map((event) => event.turnIndex),
    [0, 0, 1],
  );
  for (const { checkpointId, messagesHash } of first) {
    assert.match(checkpointId, /^[0-9a-f]{32}$/);
    assert.match(messagesHash, /^[0-9a-f]{64}$/);
  }
  assert.equal(new Set(first.map((event) => event.checkpointId)).size, 3);
  assert.deepEqual(await once(), first);
});

test("cancelling stops a waiting request and a running tool, and leaves a history that can be sent again", async (t) => {
  const hanging = await serve(t, ["hang"]);
  const stop = new AbortController();
  const api = (url) => ({ protocol: "anthropic-api", baseUrl: url, model: "m" });
  const waiting = loop(api(hanging.url), { signal: stop.signal });
  await hanging.received();
  stop.abort();
  assert.equal((await waiting.run).status, "stopped");

  const server = await serve(t, [
    claude(
      [
        { type: "tool_use", id: "t1", name: "lookup", input: {} },
        { type: "tool_use", id: "t2", name: "lookup", input: {} },
      ],
      {},
      "tool_use",
    ),
  ]);
  const second = new AbortController();
  const running = Promise.withResolvers();
  let started = 0;
  const { run } = loop(api(server.url), {
    signal: second.signal,
    callTool: () => {
      started += 1;
      running.resolve();
      return new Promise(() => {});
    },
  });
  await running.promise;
  await new Promise((resolve) => setImmediate(resolve));
  second.abort();
  const result = await run;
  assert.equal(result.status, "stopped");
  assert.equal(started, 1);
  assert.equal(server.requests.length, 1);
  assert.deepEqual(
    result.messages.at(-1).content.map((block) => [block.tool_use_id, block.is_error]),
    [
      ["t1", true],
      ["t2", true],
    ],
  );
});

test("a cut-off, refused, failed or unreadable reply ends the run with a reason and never runs its tools", async (t) => {
  t.after(() => showIn(undefined));
  const tool = [{ type: "tool_use", id: "t1", name: "lookup", input: {} }];
  const cases = [
    [claude(tool, {}, "max_tokens"), /길이/, /length limit/],
    [claude([], {}, "refusal"), /거절/, /refused/],
    [claude([], {}, "model_context_window_exceeded"), /맥락/, /context/],
    [
      { status: 429, body: { error: { message: "rate limit for synthetic-key" } } },
      /429/,
      /failed \(429\)/,
    ],
    [{ raw: "<html>" }, /읽을 수 없/, /Couldn't read/],
    [{ body: { unexpected: true } }, /읽을 수 없/, /Couldn't read/],
  ].flatMap(([reply, ko, en]) => [
    ["ko", reply, ko],
    ["en", reply, en],
  ]);
  for (const [language, reply, reason] of cases) {
    showIn(language);
    const server = await serve(t, [reply]);
    const { run, calls } = loop({
      protocol: "anthropic-api",
      baseUrl: server.url,
      model: "m",
      apiKey: "synthetic-key",
    });
    const result = await run;
    assert.equal(result.status, "failed");
    assert.match(result.error, reason);
    assert.doesNotMatch(result.error, /synthetic-key/);
    assert.equal(calls.length, 0);
  }
});

test("a run that never stops calling tools ends at the turn limit", async (t) => {
  const again = openai({ tool_calls: [call("c", "{}")] }, {});
  const server = await serve(t, [again, again, again]);
  const { run } = loop(
    { protocol: "openai-compatible", baseUrl: server.url, model: "m" },
    { maxTurns: 2 },
  );
  const result = await run;
  assert.equal(result.status, "failed");
  assert.equal(server.requests.length, 2);
});

test("keys only go to https or this Mac, and never follow a redirect", async (t) => {
  const at = (baseUrl) => apiEndpoint({ protocol: "openai-compatible", baseUrl, model: "m" });
  assert.equal(at("https://api.example.test/v1"), "https://api.example.test/v1/chat/completions");
  assert.equal(at("http://localhost:11434/v1"), "http://localhost:11434/v1/chat/completions");
  for (const baseUrl of ["https://api.example.test", "https://api.example.test/v1/"])
    assert.equal(
      apiEndpoint({ protocol: "anthropic-api", baseUrl, model: "m" }),
      "https://api.example.test/v1/messages",
    );
  assert.throws(
    () => apiEndpoint({ protocol: "other", baseUrl: "https://example.test" }),
    /protocol is not supported/,
  );
  showIn("ko");
  assert.throws(
    () => apiEndpoint({ protocol: "other", baseUrl: "https://example.test" }),
    /프로토콜/,
  );
  showIn(undefined);
  for (const refused of [
    "http://api.example.test/v1",
    "http://127.0.0.1.example.test",
    "https://user:pass@example.test",
    "file:///etc/hosts",
    "nonsense",
  ])
    assert.throws(() => at(refused), undefined, refused);
  const target = await serve(t, [claude([], {})]);
  const server = await serve(t, [{ redirect: `${target.url}/v1/messages` }]);
  const { run } = loop({
    protocol: "anthropic-api",
    baseUrl: server.url,
    model: "m",
    apiKey: "synthetic",
  });
  assert.equal((await run).status, "failed");
  assert.equal(target.requests.length, 0);
});

test("crossing the context budget archives older tool images once and keeps later turns identical", async (t) => {
  const step = (id, tokens) =>
    claude(
      [
        { type: "thinking", thinking: "", signature: `sig-${id}` },
        { type: "tool_use", id, name: "lookup", input: {} },
      ],
      { input_tokens: tokens },
      "tool_use",
    );
  const server = await serve(t, [
    step("t1", 10),
    step("t2", 200000),
    step("t3", 200000),
    claude([{ type: "text", text: "Done" }], {}),
  ]);
  const { run } = loop(
    { protocol: "anthropic-api", baseUrl: server.url, model: "m" },
    {
      callTool: async () => ({ content: [{ type: "image", mimeType: "image/png", data: "QUJD" }] }),
    },
  );
  assert.equal((await run).status, "completed");
  const sent = server.requests.map((request) => request.body.messages);
  assert.match(JSON.stringify(sent[1]), /QUJD/);
  const images = (messages) => JSON.stringify(messages).split("QUJD").length - 1;
  assert.deepEqual(sent.map(images), [0, 1, 1, 2]);
  assert.match(JSON.stringify(sent[2][2]), /image archived at compaction/);
  assert.doesNotMatch(JSON.stringify(sent[2]), /"thinking"/);
  assert.deepEqual(sent[3].slice(0, sent[2].length), sent[2]);
  assert.match(JSON.stringify(sent[3].at(-2)), /sig-t3/);
});

async function bridge(t, server, config = {}) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url))],
    {
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
      env: isolatedEnv({ extra: { HOME: "/nonexistent" } }),
    },
  );
  t.after(() => killGroup(child));
  const events = [];
  const send = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
  send({
    type: "start",
    sessionId: "thread-1",
    prompt: "Find it",
    context: "Project rules",
    actions: ["memory_save", "sessions", "help"],
    tools: declared,
    appTools: true,
    permissionMode: "ask",
    api: {
      protocol: "openai-compatible",
      baseUrl: server.url,
      model: "local-model",
      apiKey: "synthetic-key",
    },
    ...config,
  });
  for await (const line of createInterface({ input: child.stdout })) {
    const event = JSON.parse(line);
    events.push(event);
    if (event.type === "approval") send({ type: "answer", id: event.id, allow: false });
    if (event.type === "done") break;
  }
  return events;
}

test("a run with an API provider uses the app tools with the same approval and never prints the key", async (t) => {
  const save = {
    id: "c1",
    type: "function",
    function: {
      name: "t2e",
      arguments: JSON.stringify({ action: "memory_save", input: '{"title":"x"}' }),
    },
  };
  const server = await serve(t, [
    openai({ tool_calls: [save] }, { prompt_tokens: 9, completion_tokens: 1 }),
    openai({ content: "Not saved" }, { prompt_tokens: 12, completion_tokens: 2 }),
  ]);
  const events = await bridge(t, server);
  const types = events.map((event) => event.type);
  assert.equal(types[0], "context_policy");
  assert.ok(types.indexOf("configuration") < types.indexOf("message"));
  assert.equal(events.find((event) => event.type === "approval").title, "T2E memory_save");
  assert.ok(!types.includes("app_tool"));
  assert.equal(events.at(-1).status, "completed");
  assert.equal(events.findLast((event) => event.type === "message").text, "Not saved");
  assert.equal(server.requests[0].headers.authorization, "Bearer synthetic-key");
  assert.match(server.requests[0].body.messages[0].content, /Project rules/);
  assert.match(server.requests[1].body.messages.at(-1).content, /canceled/);
  assert.doesNotMatch(JSON.stringify(events), /synthetic-key/);
  const readOnly = await serve(t, [openai({ content: "Read" }, {})]);
  await bridge(t, readOnly, { readOnly: true });
  assert.equal(readOnly.requests[0].body.tools, undefined);
});

for (const [protocol, reply] of [
  [
    "openai-compatible",
    (text, id) => openai({ content: text, ...(id ? { tool_calls: [call(id, "{}")] } : {}) }, {}),
  ],
  [
    "anthropic-api",
    (text, id) =>
      claude(
        [
          { type: "text", text },
          ...(id ? [{ type: "tool_use", id, name: "lookup", input: {} }] : []),
        ],
        {},
        id ? "tool_use" : "end_turn",
      ),
  ],
])
  test(`${protocol}: messages sent during the run go with the next model call, even after a final reply`, async (t) => {
    const { requests, url } = await serve(t, [
      reply("Looking", "c1"),
      reply("Done"),
      reply("Changed"),
    ]);
    const waiting = [["Use blue"], ["And bigger"], []];
    const { run } = loop(
      { protocol, baseUrl: url, model: "local-model" },
      { takeInput: () => waiting.shift().map((text) => [{ type: "text", text }]) },
    );
    const result = await run;
    assert.equal(result.status, "completed");
    assert.equal(result.text, "Changed");
    assert.equal(requests.length, 3);
    const sent = requests.map((request) => JSON.stringify(request.body.messages));
    assert.ok(sent[1].indexOf("result 1") < sent[1].indexOf("Use blue"));
    assert.ok(!sent[1].includes("And bigger") && sent[2].includes("And bigger"));
    const roles = requests[2].body.messages.map((message) => message.role);
    assert.equal(roles.at(-1), "user");
  });

test("Usage limits require a matching phrase in either language", async () => {
  const { isUsageLimit } = await import("../../integrations/agent-bridge/limit-detect.ts");
  for (const word of [
    "사용한도",
    "사용량 한도",
    "한도에 도달",
    "한도를 초과",
    "usage limit",
    "quota reached",
    "rate_limit",
  ])
    assert.equal(isUsageLimit(word), true, word);
  for (const word of ["한도를 확인", "한도를 변경", "quota available", null])
    assert.equal(isUsageLimit(word), false);
});
