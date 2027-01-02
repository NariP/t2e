import assert from "node:assert/strict";
import test from "node:test";
import { testPacing } from "../../scripts/test-load.mjs";
import {
  evaluate,
  mergeRuns,
  nodeObservation,
  rustObservations,
} from "../../scripts/verification.mjs";
import { git, gitEnv, isolatedGitEnv } from "../support/git.mjs";

function runGitIsolatedInThisProcess(t) {
  const before = Object.keys(gitEnv).map((name) => [name, process.env[name]]);
  Object.assign(process.env, gitEnv);
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  });
}

test("source verification distinguishes failed, skipped and missing mapped tests, including similarly named tests in another file", () => {
  const plan = [
    { ids: ["F01-01"], suite: "node", file: "tests/a.test.mjs", name: "connect" },
    { ids: ["F01-02"], suite: "node", file: "tests/a.test.mjs", name: "resume" },
    { ids: ["F01-02"], suite: "node", file: "tests/a.test.mjs", name: "sign in" },
  ];
  const mk = (type, name, extra = {}) =>
    nodeObservation({
      type,
      data: { file: "tests/a.test.mjs", name, details: { duration_ms: 1 }, ...extra },
    });
  const connect = mk("test:pass", "connect");
  const actual = [
    connect,
    mk("test:pass", "resume", { skip: "browser unavailable" }),
    { ...mk("test:pass", "sign in"), file: "tests/different.test.mjs" },
  ];
  const ids = ["F01-01", "F01-02", "F01-03"];
  const rows = evaluate(ids, plan, actual);
  assert.deepEqual(
    rows.map((r) => r.status),
    ["passed", "not-run", "unmapped"],
  );
  assert.deepEqual(
    rows[1].tests.map((r) => r.status),
    ["skipped", "not-run"],
  );
  const failed = mk("test:fail", "sign in", {
    details: { error: { message: "synthetic failure" } },
  });
  assert.equal(evaluate(ids, plan, [...actual, failed])[1].status, "failed");
  assert.ok(failed.replay.includes("tests/a.test.mjs"));
  assert.equal(failed.error, "synthetic failure");
  assert.equal(mk("test:pass", "resume", { todo: "later" }).status, "todo");
});

test("Rust libtest records target, exact case, result and replay without treating captured failure output as new success", () => {
  const text =
    "     Running tests/lifecycle.rs (target/debug/deps/lifecycle-00)\n\nrunning 3 tests\ntest card::confirm ... ok\ntest card::cancel ... FAILED\ntest card::remote ... ignored, unavailable\n\nfailures:\n---- card::cancel stdout ----\ntest fake ... ok\ntest result: FAILED. 1 passed; 1 failed; 1 ignored;\n";
  const rows = rustObservations("src-tauri/Cargo.toml", text);
  assert.deepEqual(
    rows.map((r) => r.status),
    ["passed", "failed", "skipped"],
  );
  assert.equal(rows[0].file, "src-tauri/tests/lifecycle.rs");
  assert.ok(rows[1].replay.includes("--test lifecycle"));
  assert.ok(rows[1].replay.includes("card::cancel"));
});

test("nested test subprocess output cannot replace the outer Rust result or suppress later cases", () => {
  const output =
    "     Running tests/flows.rs (target/debug/deps/flows-123)\nrunning 2 tests\ntest support ... ok\nrunning 1 test\ntest child ... ok\ntest result: ok. 1 passed; 0 failed; 0 ignored;\ntest scheduled ... ok\ntest result: ok. 2 passed; 0 failed; 0 ignored;";
  assert.deepEqual(
    rustObservations("integrations/worker/Cargo.toml", output).map((r) => r.name),
    ["support", "scheduled"],
  );
  const row = nodeObservation({
    type: "test:fail",
    data: {
      name: "child step",
      file: "tests/a.test.mjs",
      nesting: 1,
      details: { error: { message: "failed" } },
    },
  });
  assert.equal(
    row.replay,
    "node --import ./tests/fixtures/network-guard.mjs --test tests/a.test.mjs",
  );
});

test("the actual Node reporter captures pass, todo, skip and failure; its failure command replays only that case", async (t) => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "verification-example-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const suite = join(dir, "example.mjs");
  const log = join(dir, "results.jsonl");
  await writeFile(
    suite,
    'import test from "node:test";test("success",()=>{});test.skip("missing browser",()=>{});test.todo("future");test("case [x] with a quote \'",()=>{throw Error("replay me")});',
  );
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
  const child = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=./scripts/node-reporter.mjs",
      `--test-reporter-destination=${log}`,
      suite,
    ],
    { encoding: "utf8", env },
  );
  assert.equal(child.status, 1);
  const records = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    records.map((r) => r.status),
    ["passed", "skipped", "todo", "failed"],
  );
  assert.throws(
    () =>
      execFileSync("/bin/sh", ["-c", records[3].replay], { encoding: "utf8", stdio: "pipe", env }),
    (e) => e.status === 1 && e.stdout.includes("replay me") && !e.stdout.includes("success"),
  );
});

test("the release verifier stops before build and tests when a preflight check fails", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { dirname, join, delimiter } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "source-phases-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  git(directory, "init", "--quiet");
  for (const name of ["scripts", "quality", "bin"]) await mkdir(join(directory, name));
  await writeFile(join(directory, ".gitignore"), ".out/\n");
  await writeFile(
    join(directory, "quality/release-scope.json"),
    JSON.stringify({ features: [], acceptance: [], quality: ["static-checks"] }),
  );
  await writeFile(
    join(directory, "quality/source-tests.json"),
    JSON.stringify([
      { ids: ["static-checks"], suite: "check", file: "package.json", name: "pnpm lint" },
    ]),
  );
  for (const name of ["verification.mjs", "source-snapshot.mjs"])
    await copyFile(
      new URL(`../../scripts/${name}`, import.meta.url),
      join(directory, "scripts", name),
    );
  await writeFile(join(directory, "scripts/toolchain.mjs"), "process.exitCode = 0;");
  await writeFile(join(directory, "bin/pnpm"), '#!/bin/sh\n[ "$1" != lint ] || exit 11\n', {
    mode: 0o755,
  });
  const id = "fixture-run";
  const result = spawnSync(process.execPath, ["scripts/verification.mjs", "verify"], {
    cwd: directory,
    env: {
      ...isolatedGitEnv(),
      T2E_VERIFICATION_RUN: id,
      PATH: [join(directory, "bin"), dirname(process.execPath), process.env.PATH].join(delimiter),
    },
    encoding: "utf8",
  });
  const output = join(directory, ".out/verification", id);
  const { phases } = JSON.parse(await readFile(join(output, "phases.json"), "utf8"));
  assert.deepEqual(
    phases.filter((p) => p.exit).map((p) => p.command),
    ["pnpm lint"],
  );
  const summary = JSON.parse(await readFile(join(output, "summary.json"), "utf8"));
  assert.equal(summary.records[0].status, "failed");
  assert.equal(summary.records[0].tests[0].replay, "pnpm lint");
  assert.equal(result.status, 11);
  assert.deepEqual(
    phases.map((phase) => phase.command),
    ["node scripts/toolchain.mjs format", "pnpm lint"],
  );
  await writeFile(
    join(directory, "bin/pnpm"),
    '#!/bin/sh\nif [ "$1" = "test" ]; then echo edited > source.txt; fi\n',
    { mode: 0o755 },
  );
  const replay = spawnSync(process.execPath, ["scripts/verification.mjs", "verify"], {
    cwd: directory,
    env: {
      ...isolatedGitEnv(),
      T2E_VERIFICATION_RUN: "changed-run",
      PATH: [join(directory, "bin"), process.env.PATH].join(delimiter),
    },
    encoding: "utf8",
  });
  assert.equal(replay.status, 1);
  const completed = JSON.parse(
    await readFile(join(directory, ".out/verification/changed-run/completed.json"), "utf8"),
  );
  assert.equal(completed.changedWhileRunning, true);
});

test("a source snapshot includes executable mode and file type while ignoring generated artifacts", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { chmod, mkdtemp, rm, symlink, unlink, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "source-stamp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, "init", "--quiet");
  const name = join(dir, "example");
  await writeFile(join(dir, ".gitignore"), "cache.txt\n");
  await writeFile(name, "target");
  const url = new URL("../../scripts/source-snapshot.mjs", import.meta.url).href;
  const digest = () =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {sourceStamp} from ${JSON.stringify(url)};console.log((await sourceStamp()).sourceSha256)`,
      ],
      { cwd: dir, encoding: "utf8", env: isolatedGitEnv() },
    ).trim();
  const file = digest();
  await writeFile(join(dir, "cache.txt"), "ignored");
  assert.equal(digest(), file);
  await chmod(name, 0o755);
  const executable = digest();
  assert.notEqual(executable, file);
  await unlink(name);
  await symlink("target", name);
  assert.notEqual(digest(), file);
});

test("a test file that ends before its tests finish is recorded with its exit code and signal", () => {
  const ended = nodeObservation({
    type: "test:fail",
    data: {
      file: "tests/a.test.mjs",
      name: "tests/a.test.mjs",
      details: {
        duration_ms: 1,
        error: { message: "test failed", cause: "test failed", exitCode: null, signal: "SIGKILL" },
      },
    },
  });
  assert.equal(
    ended.error,
    "test failed (the test file process ended early: exit code none, signal SIGKILL)",
  );
  const asserted = nodeObservation({
    type: "test:fail",
    data: {
      file: "tests/a.test.mjs",
      name: "connect",
      details: { duration_ms: 1, error: { message: "Expected 1 to equal 2" } },
    },
  });
  assert.equal(asserted.error, "Expected 1 to equal 2");
});

test("a busy machine runs fewer test files at once and waits longer, and explicit settings win", () => {
  assert.deepEqual(testPacing({ load: 2, cores: 10 }), {
    busy: 0.2,
    concurrency: 4,
    waitScale: 1,
    timeout: 120000,
  });
  assert.deepEqual(
    [testPacing({ load: 12, cores: 10 }), testPacing({ load: 86, cores: 10 })].map((p) => [
      p.concurrency,
      p.waitScale,
      p.timeout,
    ]),
    [
      [2, 2, 240000],
      [1, 4, 480000],
    ],
  );
  const chosen = testPacing({
    load: 86,
    cores: 10,
    env: { T2E_TEST_CONCURRENCY: "3", T2E_TEST_WAIT_SCALE: "1" },
  });
  assert.deepEqual([chosen.concurrency, chosen.waitScale], [3, 1]);
  assert.equal(testPacing({ load: 5, cores: 0 }).concurrency, 4);
});

test("load the run's own build steps cause does not slow its tests, while outside load still does", () => {
  const afterBuild = { load: 30, cores: 10 };
  assert.deepEqual(
    [
      testPacing({ ...afterBuild, before: [3] }),
      testPacing({ ...afterBuild, before: [25], env: { T2E_TEST_BASE_LOAD: "4" } }),
    ].map((p) => [p.concurrency, p.waitScale]),
    [
      [4, 1],
      [4, 1],
    ],
  );
  const busyBefore = testPacing({ ...afterBuild, before: [22] });
  assert.deepEqual([busyBefore.concurrency, busyBefore.waitScale], [1, 3]);
  const settled = testPacing({ load: 12, cores: 10, before: [25] });
  assert.deepEqual([settled.concurrency, settled.waitScale], [2, 2]);
  assert.equal(testPacing({ ...afterBuild, env: { T2E_TEST_BASE_LOAD: "junk" } }).concurrency, 1);
});

test("mergeRuns combines shard suites from the same source snapshot and rejects mismatched snapshots", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { mkdir, mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { sourceStamp } = await import("../../scripts/source-snapshot.mjs");
  runGitIsolatedInThisProcess(t);
  const root = await mkdtemp(join(tmpdir(), "verification-merge-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, "init", "--quiet");
  await mkdir(join(root, "quality"), { recursive: true });
  await mkdir(join(root, "scripts"), { recursive: true });
  await writeFile(join(root, ".gitignore"), ".out/\n");
  await writeFile(
    join(root, "quality/release-scope.json"),
    JSON.stringify({ features: ["F01-01"], acceptance: ["AC-01"], quality: ["static-checks"] }),
  );
  await writeFile(
    join(root, "quality/source-tests.json"),
    JSON.stringify([
      { ids: ["static-checks"], suite: "check", file: "package.json", name: "pnpm lint" },
      { ids: ["F01-01"], suite: "node", file: "tests/a.test.mjs", name: "a" },
      { ids: ["AC-01"], suite: "rust", file: "src-tauri/src/lib.rs", name: "b" },
    ]),
  );
  const stamp = await (async () => {
    const prev = process.cwd();
    process.chdir(root);
    try {
      return await sourceStamp();
    } finally {
      process.chdir(prev);
    }
  })();
  const mkShard = async (name, sourceSha256, suites) => {
    const dir = join(root, ".out", "shards", name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "run.json"),
      JSON.stringify({ id: name, kind: "source-tests", version: 1, ...stamp, sourceSha256 }),
    );
    await writeFile(
      join(dir, "phases.json"),
      JSON.stringify({
        kind: "verification-phases",
        phases: [{ command: name, exit: 0, durationMs: 5, problem: null }],
      }),
    );
    for (const [suiteFile, body] of suites) {
      await writeFile(
        join(dir, suiteFile),
        JSON.stringify({ kind: "source-test-results", runId: name, ...body }),
      );
    }
    return dir;
  };
  const s1 = await mkShard("source", stamp.sourceSha256, [
    [
      "check-node.json",
      {
        id: "check-node",
        exit: 0,
        problem: null,
        rows: [{ suite: "check", file: "package.json", name: "pnpm lint", status: "passed" }],
      },
    ],
    [
      "node-ui.json",
      {
        id: "node-ui",
        exit: 0,
        problem: null,
        rows: [{ suite: "node", file: "tests/a.test.mjs", name: "a", status: "passed" }],
      },
    ],
  ]);
  const s2 = await mkShard("rust", stamp.sourceSha256, [
    [
      "rust-src-tauri.json",
      {
        id: "rust-src-tauri",
        exit: 0,
        problem: null,
        rows: [{ suite: "rust", file: "src-tauri/src/lib.rs", name: "b", status: "passed" }],
      },
    ],
  ]);
  const merged = await mergeRuns([s1, s2], { cwd: root, id: "merged-run" });
  assert.equal(merged.failed, false);
  assert.ok(merged.summary.records.every((r) => r.status === "passed"));
  const bad = await mkShard("stale", "0".repeat(64), []);
  await assert.rejects(() => mergeRuns([s1, bad], { cwd: root, id: "bad-run" }), /snapshot/i);

  const shardFail = await mkShard("shard-fail", stamp.sourceSha256, [
    [
      "node-shard-1-of-2.json",
      {
        id: "node-shard-1-of-2",
        exit: 1,
        problem: null,
        rows: [
          {
            suite: "node",
            file: "tests/a.test.mjs",
            name: "a",
            status: "failed",
            replay: "node --test tests/a.test.mjs",
          },
        ],
      },
    ],
  ]);
  const failedMerge = await mergeRuns([s2, shardFail], { cwd: root, id: "failed-run" });
  assert.equal(failedMerge.failed, true);
  execFileSync(
    process.execPath,
    [new URL("../../scripts/regressions.mjs", import.meta.url).pathname, "failed-run"],
    { cwd: root, env: { ...process.env } },
  );
  const reg = JSON.parse(
    await readFile(join(root, ".out/verification/failed-run/regressions.json"), "utf8"),
  );
  assert.equal(reg.failures.length, 1);
  assert.equal(reg.failures[0].file, "tests/a.test.mjs");
});
