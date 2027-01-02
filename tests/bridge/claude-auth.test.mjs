import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readClaudeAuth } from "../../integrations/agent-bridge/claude-auth-cache.ts";
import { isolatedEnv } from "../support/isolated-env.mjs";

async function cli(t, script) {
  const folder = await mkdtemp(join(tmpdir(), "t2e-claude-auth-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "claude");
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
  return { path, env: isolatedEnv({ home: folder, extra: { CLAUDE_CONFIG_DIR: folder } }) };
}

test("a signed-out Claude CLI that exits with an error is read as signed out, not shown as a failed command", async (t) => {
  const out = await cli(
    t,
    `printf '%s' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'\nexit 1`,
  );
  assert.deepEqual(readClaudeAuth(out.path, out.env), {
    loggedIn: false,
    authMethod: "none",
    apiProvider: "firstParty",
  });
  const signedIn = await cli(
    t,
    `printf '%s' '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}'`,
  );
  assert.equal(readClaudeAuth(signedIn.path, signedIn.env).loggedIn, true);
  const silent = await cli(t, "exit 3");
  assert.throws(() => readClaudeAuth(silent.path, silent.env), /Command failed/);
});
