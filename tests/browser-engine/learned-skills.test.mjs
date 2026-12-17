import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  SkillStore,
  digest,
  recipe,
} from "../../integrations/browser-engine/src/learned-skills.mjs";
import { Service } from "../../integrations/browser-engine/src/worker.mjs";
import { browserTest } from "./fixture.mjs";

const STEPS = [
  { op: "find_click", query: "Create test", container: "#panel", maxScrolls: 2, timeoutMs: 3000 },
  { op: "assert", selector: "#result", text: "Saved", timeoutMs: 1000 },
];
const HTML = `<style>#panel{height:120px;width:300px;overflow:auto;position:relative}#inside{height:1500px}</style>
<div id="panel"><div id="inside">Editor loading</div></div><p id="result"></p>
<script>window.clicks=0;document.querySelector('#panel').onscroll=()=>{
 if(window.scheduled)return;window.scheduled=true;
 setTimeout(()=>{let b=document.createElement('button');b.textContent='Create test';b.style='position:absolute;top:650px';
 b.onclick=()=>{window.clicks++;document.querySelector('#result').textContent='Saved'};
 document.querySelector('#inside').append(b)},150);};</script>`;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
const withTmp = (fn) => {
  const root = mkdtempSync(join(tmpdir(), "learned-skills-test-"));
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

async function setupLearning(f) {
  f.batch = 0;
  Object.assign(f.req, { browserSkillsRoot: join(f.dir, "skills"), org: "hobby" });
  await f.page.setContent(HTML);
  f.run = (snap, steps) =>
    f.service.handle({
      ...f.req,
      args: { action: "execute", revision: snap.revision, steps, learningBatchId: String(f.batch) },
    });
  f.flush = async (status = "completed") => {
    const result = await f.service.handle({
      browserSkillsRoot: f.req.browserSkillsRoot,
      org: f.req.org,
      sid: f.req.sid,
      args: { action: "learning_flush", learningBatchId: String(f.batch), runStatus: status },
    });
    f.batch += 1;
    return result;
  };
}

browserTest("shared across sessions, persistent, faster and same result", async (f) => {
  await setupLearning(f);
  const cold = [];
  const warm = [];
  const coldReads = [];
  const warmReads = [];
  for (let i = 0; i < 3; i++) {
    f.req.sid = "claude-session";
    const store = new SkillStore(f.req.browserSkillsRoot);
    const scope = store.scope(f.req, f.page.url());
    for (const skill of store.list(scope)) store.forget(scope, skill.id);
    await f.page.reload();
    await f.page.setContent(HTML);
    let result = await f.run(await f.snapshot("claude-session"), STEPS);
    assert.equal(result.learning.status, "queued");
    assert.equal(await f.page.evaluate("window.clicks"), 1);
    assert.deepEqual((await f.snapshot()).learnedSkills, []);
    assert.equal((await f.flush()).adopted, 1);
    cold.push(result.metrics.executionMs);
    coldReads.push(result.results[0].observations);
    await f.service.close();
    f.service = new Service(f.playwright);
    f.req.sid = "codex-session";
    await f.page.reload();
    await f.page.setContent(HTML);
    const snap = await f.snapshot("codex-session");
    assert.deepEqual(snap.learnedSkills[0].steps, STEPS);
    result = await f.run(snap, STEPS);
    assert.equal(result.learning.status, "reused");
    assert.ok(result.results[0].learnedHintUsed);
    assert.equal(await f.page.evaluate("window.clicks"), 1);
    warm.push(result.metrics.executionMs);
    warmReads.push(result.results[0].observations);
    assert.equal((await f.flush()).comparisons.length, 1);
  }
  const report = {
    fixture: "lazy editor, 150ms render after scroll; 3 paired runs",
    baselineMs: cold,
    learnedMs: warm,
    baselineObservations: coldReads,
    learnedObservations: warmReads,
    toolCallsPerRun: 2,
    medianImprovementPercent: Math.round((1 - median(warm) / median(cold)) * 1000) / 10,
  };
  console.log(`LEARNING_BENCHMARK ${JSON.stringify(report)}`);
  assert.ok(median(warm) < median(cold) * 0.8);
  assert.ok(median(warmReads) < median(coldReads));
});

browserTest("failure suspends without retry and can relearn", async (f) => {
  await setupLearning(f);
  const trained = await f.run(await f.snapshot(), STEPS);
  const ident = trained.learning.skillId;
  await f.flush();
  await f.page.reload();
  await f.page.setContent(HTML.replace("textContent='Saved'", "textContent='Wrong'"));
  await assert.rejects(async () => f.run(await f.snapshot(), STEPS));
  assert.equal(await f.page.evaluate("window.clicks"), 1);
  let snap = await f.snapshot();
  assert.equal(snap.learnedSkills[0].status, "suspended");
  assert.equal(snap.learnedSkills[0].failures, 1);
  await f.flush("failed");
  await f.page.reload();
  await f.page.setContent(HTML);
  const result = await f.run(await f.snapshot(), STEPS);
  assert.equal(result.learning.status, "queued");
  assert.ok(!result.results[0].learnedHintUsed);
  await f.flush();
  const deleted = await f.service.handle({
    ...f.req,
    args: { action: "forget_skill", skillId: ident },
  });
  assert.ok(deleted.deleted);
  snap = await f.snapshot();
  assert.deepEqual(snap.learnedSkills, []);
});

browserTest("scope and unverified runs are not shared", async (f) => {
  await setupLearning(f);
  await f.run(await f.snapshot(), STEPS);
  await f.flush();
  f.req.org = "second-org";
  assert.deepEqual((await f.snapshot()).learnedSkills, []);
  f.req.org = "hobby";
  await f.page.goto("http://fixture.test/?act=another-account");
  assert.deepEqual((await f.snapshot()).learnedSkills, []);
  await f.page.setContent("<button>Open</button>");
  const result = await f.run(await f.snapshot(), [{ op: "find_click", query: "Open" }]);
  assert.equal(result.learning.status, "ineligible");
  assert.deepEqual(result.learnedSkills, []);
  f.req.readonly = true;
  await assert.rejects(
    f.service.handle({ ...f.req, args: { action: "forget_skill", skillId: "x" } }),
    { name: "ValueError" },
  );
});

browserTest("preexisting success is not training evidence", async (f) => {
  await setupLearning(f);
  await f.page.locator("#result").evaluate((e) => {
    e.textContent = "Saved";
  });
  const result = await f.run(await f.snapshot(), STEPS);
  assert.equal(result.learning.status, "disabled");
  assert.deepEqual(result.learnedSkills, []);
});

browserTest("memory failure does not fail or repeat completed action", async (f) => {
  await setupLearning(f);
  const bad = join(f.dir, "file");
  writeFileSync(bad, "not a directory");
  f.req.browserSkillsRoot = bad;
  const result = await f.run(await f.snapshot(), STEPS);
  assert.equal(result.learning.status, "unavailable");
  assert.equal(await f.page.evaluate("window.clicks"), 1);
});

test("stale parallel success cannot reactivate failed skill", () =>
  withTmp((root) => {
    const store = new SkillStore(root);
    const evidence = [{ scrolls: 1 }, { status: "verified" }];
    const ident = store.success("scope", STEPS, evidence, 100);
    const hit = store.lookup("scope", STEPS);
    store.failure("scope", ident);
    store.success("scope", STEPS, evidence, 50, hit.failures);
    assert.equal(store.lookup("scope", STEPS), null);
    assert.equal(store.list("scope")[0].status, "suspended");
    store.success("scope", STEPS, evidence, 100);
    assert.notEqual(store.lookup("scope", STEPS), null);
  }));

test("only bounded verified procedures, no inputs, scripts, uploads or coordinates", () => {
  for (const extra of [
    { op: "fill", selector: "input", text: "private" },
    { op: "click_point", x: 1, y: 1 },
    { op: "upload", selector: "input" },
    { op: "click", selector: "#publish" },
  ]) {
    assert.equal(recipe([extra, STEPS[STEPS.length - 1]]), null);
  }
  assert.equal(recipe([STEPS[0], { ...STEPS[STEPS.length - 1], text: "" }]), null);
  assert.equal(
    recipe([{ ...STEPS[0], query: "secret@example.com" }, STEPS[STEPS.length - 1]]),
    null,
  );
  withTmp((root) => {
    const store = new SkillStore(root);
    assert.equal(store.success("scope", STEPS, [{ status: "executed" }], 1), null);
    for (let i = 0; i < 140; i++)
      store.success(String(i), STEPS, [{ scrolls: 1 }, { status: "verified" }], 100);
    store.connect((db) => {
      assert.equal(db.execute("SELECT count(*) AS n FROM skills").fetchone().n, 128);
    });
  });
});

const KOREAN = [
  { op: "find_fill", query: "이름 입력", text: "홍길동" },
  { op: "find_select", query: "지역", value: "서울" },
  { op: "assert", selector: "#결과", text: "저장되었습니다 ✓", timeoutMs: 1500 },
];

test("digests match json.dumps(sort_keys=True, ensure_ascii=False) + sha256", () => {
  assert.equal(
    digest(recipe(STEPS)),
    "45531c082cf9cd1b285552b160cfd519c24b64bf14499ce4d1db748d57976b79",
  );
  assert.equal(
    digest(recipe(KOREAN)),
    "91406e197db4e6e1f0ab76f22c0ce1bb615068d056d10b81a33cd838b4d7deb4",
  );
  assert.equal(
    digest({
      z: [1, 2, { b: "한글", a: null }],
      a: { 중첩: { x: -7, y: true, f: 1.5 } },
      n: 12345678901234,
    }),
    "353855f6a8baf32197b6d369fc2940ae9b59f2b979b51ac0711efa0a3ed1ba01",
  );
});

test("scopes match urlsplit-based scope()", () => {
  assert.equal(
    SkillStore.scope(
      { org: "hobby", browserContextId: "CTX1" },
      "http://fixture.test/?act=another-account",
    ),
    "65fec5cb211cf7b62d916eb9cad3d136ab74c52ec6fbeb861706568924fdf826",
  );
  withTmp((root) =>
    assert.equal(
      new SkillStore(root).scope(
        { org: "hobby", skillContextId: null, browserContextId: "CTX1" },
        "https://예시.kr:8443/경로/a b?q=검색#frag",
      ),
      "d1be97366bf8d037a6606a00f476126c0729e89764d71adf85df730ab86bd74f",
    ),
  );
});

test("recipe keeps storage format (value-free slots, ensure_ascii JSON)", () =>
  withTmp((root) => {
    const store = new SkillStore(root);
    store.success(
      "scope",
      KOREAN,
      [{ status: "executed" }, { status: "executed" }, { status: "verified" }],
      10,
    );
    const stored = store.connect((db) => db.execute("SELECT steps FROM skills").fetchone().steps);
    assert.equal(
      stored,
      '[{"op": "find_fill", "query": "\\uc774\\ub984 \\uc785\\ub825", "param": "p0"}, {"op": "find_select", "query": "\\uc9c0\\uc5ed", "param": "p1"}, {"op": "assert", "selector": "#\\uacb0\\uacfc", "text": "\\uc800\\uc7a5\\ub418\\uc5c8\\uc2b5\\ub2c8\\ub2e4 \\u2713", "timeoutMs": 1500}]',
    );
    const ident = digest(recipe(KOREAN));
    assert.deepEqual(store.resolve("scope", ident, { p0: "김철수", p1: "부산" }), [
      { op: "find_fill", query: "이름 입력", text: "김철수" },
      { op: "find_select", query: "지역", value: "부산" },
      KOREAN[2],
    ]);
    assert.throws(() => store.resolve("scope", ident, { p0: "x" }), {
      name: "ValueError",
      message:
        "Saved procedure needs params exactly for: p0, p1. Provide each as a string; nothing executed",
    });
  }));
