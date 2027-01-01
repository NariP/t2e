import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { waitScale } from "../desktop/wait-scale.mjs";

test("opening the simulator and reading sessions never requires the agent handoff socket", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "t2e-sim-host-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const blocked = join(directory, "blocked");
  await writeFile(blocked, "not a directory");
  const commands = [
    { scope: "fixture", action: "sessions" },
    { scope: "fixture", action: "handoff", id: "missing", epoch: 0 },
    { scope: "fixture", action: "sessions" },
  ];
  const run = spawnSync(process.execPath, [resolve("integrations/simulator/host.mjs")], {
    env: { TMPDIR: blocked, TMP: blocked, TEMP: blocked, HOME: directory, PATH: "/usr/bin:/bin" },
    input: `${commands.map((command, index) => JSON.stringify({ ...command, callId: String(index) })).join("\n")}\n`,
    encoding: "utf8",
    timeout: 30000 * waitScale,
  });
  assert.equal(run.status, 0, run.stderr);
  const [before, denied, after] = run.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(before, { ok: [], callId: "0" });
  assert.equal(typeof denied.error, "string");
  assert.equal(denied.callId, "1");
  assert.deepEqual(after, { ok: [], callId: "2" });
});
