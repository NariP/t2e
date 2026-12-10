import assert from "node:assert/strict";
import test from "node:test";
import { claudeBashHooks } from "../integrations/agent-bridge/run-claude.ts";

test("F08-17 the Claude bridge lets normal git push, fetch, pull, clone and gh commands run", async () => {
  const config = {
    appTools: true,
    readOnly: false,
    permissionMode: "bypass",
    sessionId: "routing-fixture",
    cwd: "/tmp/routing-fixture",
    org: "work",
  };
  const commands = [
    "git push origin HEAD:main",
    "git fetch origin",
    "git pull --rebase",
    "git clone https://git.example.invalid/acme/app.git",
    "git -C app push",
    'gh pr create --title "Routing" --body "Synthetic"',
    "cd app && gh pr view",
  ];
  for (const command of commands) {
    for (const hook of claudeBashHooks(config)) {
      const decision = await hook({ tool_name: "Bash", tool_input: { command } });
      const output = decision?.hookSpecificOutput ?? {};
      assert.notEqual(output.permissionDecision, "deny", command);
      assert.equal(output.updatedInput, undefined, command);
      assert.doesNotMatch(JSON.stringify(decision ?? {}), /T2E_GIT|T2E_GH/, command);
    }
  }
});
