import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildExtension } from "../../integrations/chrome-extension/build.mjs";
import { inspectPackagedContracts } from "../../scripts/packaged-contracts.mjs";

test("extracted release resources prove attribution and run precisely the pinned browser contracts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-run-packaged-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resources = join(root, "resources");
  await mkdir(join(resources, "chrome"), { recursive: true });
  const built = await buildExtension(join(root, "build"));
  await copyFile(built.archive, join(resources, "chrome", "t2e-chrome-extension.zip"));
  for (const file of ["LICENSE", "NOTICE", "TRADEMARK.md"])
    await copyFile(file, join(resources, file));
  const source = join(root, "source.tar.gz");
  execFileSync("tar", ["-czf", source, "-C", resources, "LICENSE", "NOTICE", "TRADEMARK.md"]);
  const findings = await inspectPackagedContracts(resources, source);
  assert.deepEqual(
    findings.map((v) => v.id),
    ["AC-52", "AC-56"],
  );
  assert.deepEqual(findings[1].evidence.hostResults, [["mint"], ["rose"]]);
  assert.match(findings[1].evidence.protocolSha256, /^[a-f0-9]{64}$/);
  assert.equal(findings[1].evidence.changedHashRejected, true);
  assert.equal(findings[1].evidence.reversedDependencyRejected, true);
  await writeFile(join(resources, "NOTICE"), "Unsigned example");
  await assert.rejects(inspectPackagedContracts(resources, source), /NOTICE/);
});
