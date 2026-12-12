import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inspectCommitGovernance, inspectSpecIntegrity } from "../../scripts/spec-gate.mjs";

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

test("inspectCommitGovernance enforces Spec-Ref, SPEC.md, or tests while supporting open-source mode", () => {
  const scopeIds = new Set(["N-01", "F01-01", "AC-01", "static-checks"]);

  assert.deepEqual(
    inspectCommitGovernance({
      stagedFiles: ["desktop-ui/src/app.tsx", "SPEC.md"],
      message: "Feat: Add feature\n",
      scopeIds,
      hasSpec: true,
    }).errors,
    [],
  );

  assert.deepEqual(
    inspectCommitGovernance({
      stagedFiles: ["desktop-ui/src/app.tsx"],
      message: "Feat: Add feature\n\nSpec-Ref: F01-01\n",
      scopeIds,
      hasSpec: true,
    }).errors,
    [],
  );

  const missingFeat = inspectCommitGovernance({
    stagedFiles: ["desktop-ui/src/app.tsx"],
    message: "Feat: Add feature without spec\n",
    scopeIds,
    hasSpec: true,
  });
  assert.equal(missingFeat.errors.length, 1);

  const unknownRef = inspectCommitGovernance({
    stagedFiles: ["desktop-ui/src/app.tsx"],
    message: "Fix: Bug\n\nSpec-Ref: NOPE-99\n",
    scopeIds,
    hasSpec: true,
  });
  assert.match(unknownRef.errors[0], /Unknown Spec-Ref ID "NOPE-99"/);

  const missingFix = inspectCommitGovernance({
    stagedFiles: ["src-tauri/src/lib.rs"],
    message: "Fix: Handle empty input\n",
    scopeIds,
    hasSpec: true,
  });
  assert.equal(missingFix.errors.length, 1);

  assert.deepEqual(
    inspectCommitGovernance({
      stagedFiles: ["src-tauri/src/lib.rs", "tests/bridge/sample.test.mjs"],
      message: "Fix: Handle empty input\n",
      scopeIds,
      hasSpec: false,
    }).errors,
    [],
  );

  assert.deepEqual(
    inspectCommitGovernance({
      stagedFiles: ["scripts/spec-gate.mjs", "tests/factory/spec-gate.test.mjs"],
      message: "Chore: Tighten static gate\n",
      scopeIds,
      hasSpec: true,
    }).errors,
    [],
  );
});
