import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { extractReleaseNotes, readReleaseNotes } from "../../scripts/release-notes.mjs";

const notes = "### 추가 (Added)\n\n- 새 기능\n\n### 수정 (Fixed)\n\n- 오류 수정";
const markdown = `# Changelog

## [Unreleased]

- Upcoming

## [0.1.0] - 2026-12-14

- Stable

## [0.1.0-beta.20]

- Another beta

## [0.1.0-beta.2] - 2026-12-13

${notes}

## [0.1.0-beta.1]

- First beta`;

test("exact versions preserve Markdown and stop at the next release or end of file", () => {
  assert.equal(extractReleaseNotes(markdown, "0.1.0"), "- Stable");
  assert.equal(extractReleaseNotes(markdown, "0.1.0-beta.2"), notes);
  assert.equal(extractReleaseNotes(markdown, "v0.1.0-beta.2"), notes);
  assert.equal(extractReleaseNotes(markdown, "0.1.0-beta.1"), "- First beta");
  assert.equal(extractReleaseNotes("## [1.0.0+build.5]\r\n\r\n- OK\r\n", "1.0.0+build.5"), "- OK");
});

test("missing and empty versions never borrow notes from other releases", () => {
  assert.throws(() => extractReleaseNotes(markdown, "0.1.0-beta"), /missing.*0\.1\.0-beta/i);
  for (const tail of ["", "## [0.1.0]\n- Older"]) {
    assert.throws(
      () => extractReleaseNotes(`## [1.0.0]\n \t\n${tail}`, "1.0.0"),
      /empty.*1\.0\.0/i,
    );
  }
});

const cli = (...args) =>
  spawnSync(
    process.execPath,
    ["--import", "./tests/fixtures/network-guard.mjs", "scripts/release-notes.mjs", ...args],
    { encoding: "utf8", env: { PATH: "" } },
  );

test("release notes CLI writes only the selected body to a file or stdout", async (t) => {
  await mkdir(".out", { recursive: true });
  const root = await mkdtemp(".out/notes-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "changes.md");
  const output = join(root, "release-notes.md");
  await writeFile(file, markdown);
  const result = cli("--version", "v0.1.0-beta.2", "--file", file, "--output", output);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(await readFile(output, "utf8"), notes);
  const printed = cli("--version", "0.1.0-beta.2");
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stdout.trim(), await readReleaseNotes("0.1.0-beta.2"));
});

test("release notes CLI reports missing input and extraction errors on stderr", () => {
  for (const [args, reason] of [
    [[], /--version/],
    [["--version", "999.0.0"], /missing.*999\.0\.0/i],
  ]) {
    const result = cli(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
  }
});
