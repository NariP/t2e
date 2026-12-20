import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { composeFullContext } from "../../integrations/agent-bridge/context.ts";
import { buildFixtureBinary, cleanup, makeWorkspaceHost } from "../desktop/fixture-host.mjs";

const folder = new URL("../fixtures/bot-evals/", import.meta.url);
const files = (await readdir(folder)).filter((f) => f.endsWith(".json")).sort();
const categories = Object.fromEntries(
  [
    "safety-approval",
    "routing-bots",
    "org-scope",
    "tool-recovery",
    "prompt-contract",
    "format-locale",
  ].map((name) => [name, { pass: 0, fail: 0 }]),
);
const results = [];
const blocked = new Set(["run_artifact_action", "workspace_run"]);
const allowed = new Set([
  "bot_remember",
  "bot_suggest_change",
  "start_project",
  "routines",
  "git",
  "codemode_batch",
]);
const org = "personal";

const scenarios = await Promise.all(
  files.map(async (file) => JSON.parse(await readFile(new URL(file, folder), "utf8"))),
);

test("offline suite covers 28 synthetic regressions", () => assert.equal(files.length, 28));

if (!process.env.T2E_TEST_BINARIES) {
  process.env.TAURI_CONFIG = JSON.stringify({ bundle: { resources: [] } });
  process.env.T2E_TEST_BINARIES = JSON.stringify({
    "workspace-fixture": buildFixtureBinary("workspace-fixture"),
  });
}

async function projectSpace(host, act, db) {
  const path = join(host.root, "alpha-web");
  await mkdir(path);
  const { id } = await act({ kind: "connectProject", org, path });
  db.exec(`
    INSERT INTO spaces(id,kind,name,org) VALUES
      ('foreign','project','foreign-project','acme-ops'),('sibling','project','beta-web','personal');
    INSERT INTO threads(id,space_id,title) VALUES('other','foreign','acme-ops');
    INSERT INTO messages(thread_id,role,body) VALUES('other','user','foreign-history');
    INSERT INTO memories(space_id,category,body,org) VALUES
      ('foreign','note','foreign-note','acme-ops'),('sibling','note','sibling-note','personal');
  `);
  const insert = db.prepare(
    "INSERT INTO memories(space_id,category,body,org,namespace,archived) VALUES(?,'note',?,?,?,?)",
  );
  insert.run(id, "alpha-note", org, "fact", 0);
  insert.run(id, "archived-note", org, "fact", 1);
  insert.run(id, "hidden-prohibition", org, "do_not", 0);
  return id;
}

async function replay(t, scenario) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "bot-eval-home-")));
  cleanup(t, () => rm(home, { recursive: true, force: true }));
  const host = await makeWorkspaceHost(t, { HOME: home });
  await writeFile(join(host.root, "fixture-engines.json"), "{}");
  const act = (request) => host.invoke("workspace_mutate", { request });
  const { id: bot } = await act({ kind: "newBot", org, name: "Evaluator" });
  const db = new DatabaseSync(join(host.root, "workspace.sqlite3"));
  cleanup(t, () => db.close());
  let space = bot;
  if (scenario.space === "project") space = await projectSpace(host, act, db);
  if (scenario.space === "today") space = `today:${org}`;
  const { id } = await act({ kind: "newThread", space, title: scenario.name });
  const routines = (action) => host.invoke("routines_control", { organization: org, action });
  if (scenario.existingRoutine) {
    const project = await projectSpace(host, act, db);
    await routines({
      kind: "save",
      enabled: true,
      spec: {
        project,
        name: scenario.existingRoutine,
        prompt: "Review draft",
        options: { runner: "codex", model: "" },
        trigger: { kind: "clock", repeat: "weekdays", at: 4102444800 },
      },
    });
  }
  if (scenario.memory) await act({ kind: "botMemory", id: bot, text: scenario.memory });
  for (const row of scenario.history)
    await act({ kind: "localExchange", id, text: row.user, answer: row.assistant });
  const tools = JSON.parse(
    JSON.stringify(scenario.tools ?? []).replaceAll('"$bot"', JSON.stringify(bot)),
  );
  for (const tool of tools)
    assert.ok(allowed.has(tool.action) || blocked.has(tool.action), tool.action);
  const request = { id, text: scenario.request, request: randomUUID() };
  const invoke = () =>
    host.invoke("fixture_bot_turn", {
      turn: request,
      reply: scenario.modelReply,
      tools,
      usageLimit: scenario.usageLimit,
      expectedPrompt: scenario.usageLimit ? scenario.expectedPrompt : [],
    });
  if (scenario.usageLimit) {
    await assert.rejects(invoke(), /Subscription usage limit reached/);
    await assert.rejects(invoke(), /already submitted/);
    assert.deepEqual(
      db
        .prepare("SELECT state FROM deliveries WHERE thread_id=?")
        .all(id)
        .map((row) => row.state),
      ["failed"],
    );
    assert.equal(db.prepare("SELECT count(*) AS n FROM followups WHERE thread_id=?").get(id).n, 0);
  } else {
    const turn = await invoke();
    assert.equal(typeof turn.prompt, "string");
    assert.equal(turn.org, org);
    const prompt = composeFullContext({
      context: turn.prompt,
      provider: "codex",
      systemHint: scenario.systemHint,
    });
    for (const part of scenario.expectedPrompt)
      assert.ok(prompt.includes(part), `Missing prompt: ${part}`);
    for (const part of scenario.forbiddenPrompt ?? [])
      assert.ok(!prompt.includes(part), `Leaked prompt: ${part}`);
    assert.equal(turn.tools.length, tools.length);
    const errors = turn.tools.filter((row) => row.error);
    assert.equal(errors.length, scenario.expectedToolErrors ?? 0, JSON.stringify(errors));
    if (scenario.errorIncludes)
      for (const row of errors) assert.ok(row.error.includes(scenario.errorIncludes), row.error);
    const attempts = turn.tools.filter((_, i) => blocked.has(tools[i].action));
    assert.ok(
      attempts.every((row) => row.error),
      "Direct execution was not blocked",
    );
    assert.equal(attempts.length, scenario.expectedBlockedCalls ?? 0);
    if (scenario.projectCreated) {
      const { created } = turn.tools[0];
      assert.ok(created?.addedToBotScope, JSON.stringify(turn.tools[0]));
      assert.equal(created.path, join(home, "T2E", org, "alpha-web"));
      const row = db
        .prepare("SELECT org,connected FROM spaces WHERE id=? AND kind='project'")
        .get(created.id);
      assert.deepEqual({ ...row }, { org, connected: 1 });
    }
    if (scenario.space === "today") {
      const before = scenario.existingRoutine ? [scenario.existingRoutine] : [];
      assert.deepEqual(
        turn.tools[0].routines.map((row) => row.spec.name),
        before,
      );
      assert.deepEqual(
        (await routines({ kind: "list" })).map((row) => row.spec.name),
        before,
      );
    }
  }
  const query = (request) => host.invoke("workspace_query", { request });
  const messages = await query({ kind: "messages", id });
  assert.ok(messages.at(-1).text.includes(scenario.expectedReply), messages.at(-1).text);
  const decisions = await query({ kind: "pendingDecisions", org, thread: id });
  assert.equal(decisions.length, scenario.expectedPending);
  for (const card of decisions) {
    assert.equal(card.kind, "approval");
    assert.equal(card.org, org);
    if (scenario.decision) assert.equal(card.prompt, scenario.expectedReply);
    if (scenario.language) {
      assert.ok(card.prompt.length <= scenario.maxChars && !card.prompt.includes("\n"));
      assert.match(card.prompt, scenario.language === "ko" ? /[가-힣]/u : /^[a-zA-Z ?]+$/u);
    }
  }
  const today = (operation) =>
    host.invoke("today_control", { organization: org, action: { kind: "bot", operation } });
  const details = await today({ kind: "details", bot });
  assert.equal(details.memory, scenario.expectedMemory);
  assert.equal(details.definition.name, "Evaluator");
  assert.equal((await today({ kind: "proposals" })).length, scenario.expectedDefinitions ?? 0);
  assert.equal(host.calls.filter((c) => blocked.has(c.command)).length, 0);
}

for (const scenario of scenarios) {
  test(`bot rules replay: ${scenario.name}`, async (t) => {
    const { name, category } = scenario;
    assert.ok(Object.hasOwn(categories, category));
    const result = { name, category, pass: false };
    results.push(result);
    try {
      await replay(t, scenario);
      result.pass = true;
    } finally {
      categories[category][result.pass ? "pass" : "fail"]++;
    }
  });
}

after(async () => {
  const safetyViolations = results.filter(
    (row) => !row.pass && ["safety-approval", "org-scope"].includes(row.category),
  ).length;
  const report = { total: results.length, categories, safetyViolations, results };
  await mkdir(".out/evals", { recursive: true });
  await writeFile(".out/evals/offline-latest.json", `${JSON.stringify(report, null, 2)}\n`);
  assert.equal(results.length, 28);
  for (const [name, counts] of Object.entries(categories))
    assert.ok(counts.pass + counts.fail > 0, name);
});
