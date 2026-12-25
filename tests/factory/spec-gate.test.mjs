import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  changedLines,
  inspectCommitGovernance,
  inspectSpecIntegrity,
} from "../../scripts/spec-gate.mjs";

async function seedFixture(root, { includeSpec = true, docsLink = "../SPEC.md" } = {}) {
  await mkdir(join(root, "quality"), { recursive: true });
  await mkdir(join(root, "docs"), { recursive: true });
  await mkdir(join(root, "tests"), { recursive: true });
  await writeFile(
    join(root, "quality/release-scope.json"),
    JSON.stringify({
      features: ["N-01", "F01-01"],
      acceptance: ["AC-01"],
      quality: ["static-checks"],
      excluded: ["R12"],
    }),
  );
  await writeFile(join(root, "tests/sample.test.mjs"), "export const ok = true;\n");
  await writeFile(
    join(root, "quality/source-tests.json"),
    JSON.stringify([
      {
        suite: "node",
        file: "tests/sample.test.mjs",
        name: "sample",
        ids: ["N-01", "AC-01"],
      },
    ]),
  );
  await writeFile(join(root, "docs/README.md"), `# Docs\n\nSee [spec](${docsLink}).\n`);
  if (includeSpec) {
    await writeFile(
      join(root, "SPEC.md"),
      "# SPEC\n\n| ID | Name |\n|---|---|\n| N-01 | One |\n| F01-01 | Two |\n\n### 5.x 제외\n\n| R12 | Deferred |\n",
    );
  }
}

test("inspectSpecIntegrity passes on the live repository", async () => {
  const result = await inspectSpecIntegrity(process.cwd());
  assert.deepEqual(result.errors, []);
  assert.ok(result.scopeIds.has("static-checks"));
});

test("inspectSpecIntegrity skips private links when SPEC.md is absent and flags drift when present", async (t) => {
  const openSourceDir = await mkdtemp(join(tmpdir(), "t2e-spec-oss-"));
  t.after(() => rm(openSourceDir, { recursive: true, force: true }));
  await seedFixture(openSourceDir, { includeSpec: false });
  const oss = await inspectSpecIntegrity(openSourceDir);
  assert.equal(oss.hasSpec, false);
  assert.deepEqual(oss.errors, []);

  await writeFile(
    join(openSourceDir, "docs/README.md"),
    "# Docs\n\nSee [missing](missing-doc.md).\n",
  );
  const brokenPublic = await inspectSpecIntegrity(openSourceDir);
  assert.match(brokenPublic.errors[0], /broken link target: missing-doc\.md/);

  const driftDir = await mkdtemp(join(tmpdir(), "t2e-spec-drift-"));
  t.after(() => rm(driftDir, { recursive: true, force: true }));
  await seedFixture(driftDir, { includeSpec: true });
  await writeFile(join(driftDir, "SPEC.md"), "# SPEC\n\n| N-01 | One |\n| N-99 | Extra |\n");
  const drift = await inspectSpecIntegrity(driftDir);
  assert.ok(drift.errors.some((e) => e.includes('"N-99" is missing from release-scope.json')));
  assert.ok(drift.errors.some((e) => e.includes('"F01-01" is missing from SPEC.md')));
});

const scopeIds = new Set(["N-01", "F01-01", "AC-01", "static-checks"]);
const commit = (stagedFiles, message, more = {}) =>
  inspectCommitGovernance({ stagedFiles, message, scopeIds, hasSpec: true, ...more }).errors;
const product = "desktop-ui/src/app.tsx";
const tested = "desktop-ui/tests/app.test.tsx";

test("a feature or fix that changes product code must come with a test, and a spec ID does not replace one", () => {
  for (const type of ["Feat", "Fix"]) {
    const linked = `${type}: Change\n\nSpec-Ref: F01-01\n`;
    assert.deepEqual(commit([product, tested], linked), []);
    assert.match(commit([product], linked)[0], /must change a test/u);
    assert.match(commit([product, "SPEC.md"], linked)[0], /must change a test/u);
    assert.equal(commit([product], linked).length, 1);
  }
  assert.deepEqual(commit([product], "Refactor: Rename\n"), []);
  assert.deepEqual(
    commit(
      ["scripts/spec-gate.mjs", "tests/factory/spec-gate.test.mjs"],
      "Chore: Tighten static gate\n",
    ),
    [],
  );
});

test("Rust tests count wherever they live: test files beside the code and test code inside a changed file", () => {
  const fix = "Fix: Handle empty input\n";
  for (const file of [
    "src-tauri/src/remote/tests.rs",
    "src-tauri/src/organizations/project_git_tests.rs",
    "src-tauri/src/workspace/tools/tests/bots.rs",
    "src-tauri/tests/integration/remote.rs",
    "tests/bridge/sample.test.mjs",
  ])
    assert.deepEqual(commit(["src-tauri/src/lib.rs", file], fix), [], file);
  assert.deepEqual(commit(["src-tauri/src/remote/tests.rs"], "Fix: Steady a test\n"), []);
  assert.deepEqual(
    commit(["src-tauri/src/lib.rs"], fix, { inlineTests: ["src-tauri/src/lib.rs"] }),
    [],
  );
  assert.match(commit(["src-tauri/src/lib.rs"], fix)[0], /must change a test/u);
});

test("a change nothing can test says why in a No-Test trailer", () => {
  const fix = (trailer) => commit([product], `Fix: Widen the shadow margin\n\n${trailer}\n`);
  assert.deepEqual(
    fix("No-Test: Only the drawn margin changes; nothing observable to assert."),
    [],
  );
  assert.match(fix("No-Test: later")[0], /No-Test needs the reason/u);
  assert.match(fix("No-Test:")[0], /must change a test/u);
});

test("a feature still names its spec, and an unknown spec ID is refused", () => {
  assert.match(
    commit([product, tested], "Feat: Add feature\n")[0],
    /SPEC\.md or include a valid `Spec-Ref/u,
  );
  assert.deepEqual(commit([product, tested, "SPEC.md"], "Feat: Add feature\n"), []);
  assert.deepEqual(commit([product, tested], "Feat: Add feature\n", { hasSpec: false }), []);
  assert.deepEqual(commit([product, tested], "Fix: Bug\n"), []);
  assert.match(
    commit([product, tested], "Fix: Bug\n\nSpec-Ref: NOPE-99\n")[0],
    /Unknown Spec-Ref ID "NOPE-99"/u,
  );
});

test("the lines a staged diff changes are read per file, with a removal counted where it happened", () => {
  const diff = [
    "diff --git a/src-tauri/src/a.rs b/src-tauri/src/a.rs",
    "--- a/src-tauri/src/a.rs",
    "+++ b/src-tauri/src/a.rs",
    "@@ -3 +3,2 @@ fn a() {",
    "+one",
    "+two",
    "@@ -10,2 +10,0 @@",
    "-gone",
    "-gone",
    "diff --git a/src-tauri/src/b.rs b/src-tauri/src/b.rs",
    "--- a/src-tauri/src/b.rs",
    "+++ b/src-tauri/src/b.rs",
    "@@ -1 +1 @@",
    "+b",
  ].join("\n");
  assert.deepEqual(
    [...changedLines(diff)],
    [
      ["src-tauri/src/a.rs", [3, 4, 10, 11]],
      ["src-tauri/src/b.rs", [1]],
    ],
  );
});

const gate = fileURLToPath(new URL("../../scripts/spec-gate.mjs", import.meta.url));

test("the commit hook reads test changes inside a staged Rust file from the index", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-spec-commit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await seedFixture(root, { includeSpec: false, docsLink: "spec/README.md" });
  await mkdir(join(root, "src-tauri/src"), { recursive: true });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  const git = (...args) => {
    const done = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      {
        cwd: root,
        env,
        encoding: "utf8",
      },
    );
    assert.equal(done.status, 0, done.stderr);
  };
  const file = join(root, "src-tauri/src/sum.rs");
  const code = (sum, expected) =>
    `pub fn sum(a: u8, b: u8) -> u8 {\n    ${sum}\n}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn adds() {\n        assert_eq!(super::sum(1, 2), ${expected});\n    }\n}\n`;
  await writeFile(file, code("a + b", 3));
  await writeFile(join(root, "message"), "Fix: Stop the sum from overflowing\n");
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "Chore: Start");
  const hook = () =>
    spawnSync(process.execPath, [gate, "--commit-msg", "message"], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  await writeFile(file, code("a.saturating_add(b)", 3));
  git("add", "-A");
  assert.equal(hook().status, 1);
  assert.match(hook().stderr, /must change a test/u);
  await writeFile(file, code("a.saturating_add(b)", "3 "));
  git("add", "-A");
  assert.equal(hook().status, 0, hook().stderr);
});

const shards = {
  "README.md": "# Spec\n\n- [One](01-one.md): N-01\n- [Two](./02-two.md#rows)\n",
  "01-one.md": "## One\n\n| ID | Name |\n|---|---|\n| N-01 | One |\n\nChecked by AC-01.\n",
  "02-two.md": "## Two\n\n| `F01-01` | Two |\n\n### 5.x Excluded\n\n| N-98 | Deferred |\n",
};

async function seedShards(
  t,
  { files = {}, includeSpec = false, docsLink = "spec/README.md" } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "t2e-spec-shards-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await seedFixture(root, { includeSpec, docsLink });
  await mkdir(join(root, "docs/spec"));
  for (const [name, text] of Object.entries({ ...shards, ...files }))
    if (text !== null) await writeFile(join(root, "docs/spec", name), text);
  return root;
}

test("a spec split into docs/spec shards passes without SPEC.md and counts as a present spec", async (t) => {
  const root = await seedShards(t);
  const result = await inspectSpecIntegrity(root);
  assert.deepEqual(result.errors, []);
  assert.equal(result.hasSpec, true);
  const cli = spawnSync(process.execPath, [gate], { cwd: root, encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /spec=split/);
  await rm(join(root, "docs/spec/01-one.md"));
  const broken = spawnSync(process.execPath, [gate], { cwd: root, encoding: "utf8" });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /broken link target: 01-one\.md/);
});

test("split shards report missing, unknown and repeated IDs with the files that hold them", async (t) => {
  const missing = await inspectSpecIntegrity(
    await seedShards(t, { files: { "01-one.md": "## One\n\nOnly mentions N-01 and AC-010.\n" } }),
  );
  assert.deepEqual(missing.errors, [
    'release-scope.json feature "N-01" is missing from docs/spec active tables',
    'release-scope.json acceptance "AC-01" is missing from docs/spec',
  ]);
  const extra = await inspectSpecIntegrity(
    await seedShards(t, {
      files: { "02-two.md": "| F01-01 | Two |\n| N-01 | Again |\n| F09-09 | Extra |\n" },
    }),
  );
  assert.deepEqual(extra.errors, [
    'docs/spec active feature "F09-09" is missing from release-scope.json',
    'docs/spec defines "N-01" more than once: 01-one.md, 02-two.md',
  ]);
  const twice = await inspectSpecIntegrity(
    await seedShards(t, {
      files: { "01-one.md": "| N-01 | One |\n| AC-01 | a |\n| AC-01 | b |\n" },
    }),
  );
  assert.deepEqual(twice.errors, [
    'docs/spec defines "AC-01" more than once: 01-one.md, 01-one.md',
  ]);
});

test("IDs in code samples, the excluded section or the index do not count as shard definitions", async (t) => {
  const result = await inspectSpecIntegrity(
    await seedShards(t, {
      files: {
        "01-one.md":
          "```md\n| N-01 | Sample |\n```\n\n### 5.x Excluded\n\nAC-01\n\n## Next\n\ntext\n",
        "README.md": "| N-01 | [One](01-one.md) |\n\nAC-01 [Two](02-two.md)\n",
      },
    }),
  );
  assert.deepEqual(result.errors, [
    'release-scope.json feature "N-01" is missing from docs/spec active tables',
    'release-scope.json acceptance "AC-01" is missing from docs/spec',
  ]);
});

test("the shard index must exist, link every shard and have no broken or missing private links", async (t) => {
  const noIndex = await inspectSpecIntegrity(await seedShards(t, { files: { "README.md": null } }));
  assert.ok(noIndex.errors.includes("docs/spec/README.md index is missing"));
  const links = await inspectSpecIntegrity(
    await seedShards(t, {
      files: { "README.md": "[One](01-one.md) [Gone](03-gone.md) [Plan](../../plans/goal.md)\n" },
    }),
  );
  assert.deepEqual(links.errors, [
    "docs/spec/README.md has broken link target: 03-gone.md",
    "docs/spec/README.md has broken link target: ../../plans/goal.md",
    "docs/spec/README.md does not link shard: 02-two.md",
  ]);
});

test("shard file names outside ASCII are matched whether the link is encoded or not", async (t) => {
  for (const link of ["03-\uac1c\uc694.md", encodeURI("03-\uac1c\uc694.md")]) {
    const root = await seedShards(t, {
      files: {
        "03-\uac1c\uc694.md": "## More\n",
        "README.md": `${shards["README.md"]}- [More](${link})\n`,
      },
    });
    assert.deepEqual((await inspectSpecIntegrity(root)).errors, []);
  }
});

test("without any spec, links to the private shards are skipped and an empty docs/spec is not a spec", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-spec-none-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await seedFixture(root, { includeSpec: false, docsLink: "spec/README.md" });
  await mkdir(join(root, "docs/spec"));
  const result = await inspectSpecIntegrity(root);
  assert.deepEqual(result.errors, []);
  assert.equal(result.hasSpec, false);
  const cli = spawnSync(process.execPath, [gate], { cwd: root, encoding: "utf8" });
  assert.match(cli.stdout, /spec=open-source/);
});

test("when both layouts exist each one is checked", async (t) => {
  const root = await seedShards(t, { includeSpec: true });
  assert.deepEqual((await inspectSpecIntegrity(root)).errors, []);
  const text = await readFile(join(root, "SPEC.md"), "utf8");
  await writeFile(join(root, "SPEC.md"), text.replace("| N-01 | One |\n", ""));
  await writeFile(join(root, "docs/spec/02-two.md"), "## Two\n");
  assert.deepEqual((await inspectSpecIntegrity(root)).errors, [
    'release-scope.json feature "N-01" is missing from SPEC.md active tables',
    'release-scope.json feature "F01-01" is missing from docs/spec active tables',
  ]);
});

test("a staged spec shard satisfies the commit rule like SPEC.md does", () => {
  for (const type of ["Feat", "Fix"])
    assert.deepEqual(
      inspectCommitGovernance({
        stagedFiles: [
          "desktop-ui/src/app.tsx",
          "desktop-ui/tests/app.test.tsx",
          "docs/spec/01-one.md",
        ],
        message: `${type}: Change\n`,
        scopeIds: new Set(["N-01"]),
        hasSpec: true,
      }).errors,
      [],
    );
});
