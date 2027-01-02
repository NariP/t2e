import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fakeSpace, launchFake } from "./fixtures/scripted-run.mjs";

const RULE_FILE_LIMIT = 24_000;
const WORKSPACE_RULES_ROOM = 6_000;
const rules = "Follow the workspace rules.";
const sections = "## Goal\nShip the notes page\n\n## Open items\n- Renew the certificate";

function start(t, { space = fakeSpace(t), env = {}, config = {} } = {}) {
  return launchFake(t, {
    kind: "gemini",
    space,
    env,
    config: { sessionId: "notes", context: rules, afterCompaction: sections, ...config },
  });
}
async function finish(run) {
  const done = await run.wait((event) => event.type === "done", "done");
  assert.equal(done.status, "completed", done.error);
}
const launches = (run) => run.records().filter((entry) => entry.argv);
const after = (argv, flag) => argv.flatMap((arg, i) => (arg === flag ? [argv[i + 1]] : []));
const prompt = ({ argv }) => after(argv, "-p")[0];
const given = ({ argv }) => after(argv, "--add-dir").at(-1);
const keptRequest = (run) => readFileSync(join(given(launches(run).at(-1)), "request.md"), "utf8");

test("gemini: the working rules go to a rule file, never into the user's message", async (t) => {
  const space = fakeSpace(t);
  const first = start(t, { space, config: { workDirs: ["/fixture/project"] } });
  await finish(first);
  const [opened] = launches(first);
  assert.ok(!prompt(opened).includes(rules));
  assert.ok(prompt(opened).startsWith("hello"));
  const file = join(given(opened), "AGENTS.md");
  const written = readFileSync(file, "utf8");
  assert.ok(written.includes(rules));
  assert.match(written, /wait_for/);
  assert.ok(Buffer.byteLength(written) < RULE_FILE_LIMIT - WORKSPACE_RULES_ROOM);

  const second = start(t, { space, config: { resume: "c1", context: "Newer rules." } });
  await finish(second);
  const resumed = launches(second).at(-1);
  assert.equal(given(resumed), dirname(file));
  assert.ok(file.startsWith(space.tmp));
  assert.ok(prompt(resumed).startsWith("hello"));
  const updated = readFileSync(file, "utf8");
  assert.ok(updated.includes("Newer rules.") && !updated.includes(rules));
});

test("gemini: two conversations never share a rule folder", async (t) => {
  const space = fakeSpace(t);
  const folders = [];
  for (const sessionId of ["one", "two"]) {
    const run = start(t, { space, config: { sessionId } });
    await finish(run);
    folders.push(given(launches(run).at(-1)));
  }
  assert.notEqual(folders[0], folders[1]);
});

test("gemini: a compaction is reported, and the request, finished steps and open items stay readable", async (t) => {
  const run = start(t, {
    env: { FAKE_COMPACTION: "1" },
    config: { contextUpdate: "## Scripts\n- build" },
  });
  await finish(run);
  const compactions = run.events.filter((event) => event.type === "compaction");
  assert.deepEqual(
    compactions.map((event) => event.data),
    [{ provider: "gemini" }],
  );
  assert.ok(run.events.some((event) => event.type === "activity" && /compacted/.test(event.text)));
  assert.equal(launches(run).length, 1);
  const kept = keptRequest(run);
  const order = [
    "hello",
    "fake reply",
    "make film",
    "Ship the notes page",
    "Renew the certificate",
  ];
  const places = order.map((text) => kept.indexOf(text));
  assert.ok(!places.includes(-1), kept);
  assert.deepEqual(
    places,
    places.toSorted((a, b) => a - b),
  );
  assert.ok(!kept.includes("## Scripts"));
  const [opened] = launches(run);
  const instructions = readFileSync(join(given(opened), "AGENTS.md"), "utf8");
  assert.ok(instructions.includes(join(given(opened), "request.md")));
});

test("gemini: a message sent during the run joins the kept request", async (t) => {
  const run = start(t, { env: { FAKE_MODE: "hold", FAKE_COMPACTION: "resumed" } });
  await run.wait((event) => event.type === "message", "reply");
  run.send({ type: "steer", id: "later", prompt: "Make it blue" });
  await finish(run);
  const kept = keptRequest(run);
  assert.ok(kept.indexOf("hello") < kept.indexOf("Make it blue"), kept);
});
