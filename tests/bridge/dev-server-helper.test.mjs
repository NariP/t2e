import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(
  new URL("../../integrations/agent-bridge/dev-servers.ts", import.meta.url),
);
const scratch = mkdtempSync(join(tmpdir(), "t2e-dev-server-helper-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const listRequest = (root) =>
  Buffer.from(JSON.stringify({ action: "list", root, sessionId: "session-a" })).toString("base64");

test("the dev server helper answers when it is started through a linked folder", () => {
  const linked = join(scratch, "linked-bridge");
  symlinkSync(dirname(helper), linked, "dir");
  const out = spawnSync(
    process.execPath,
    [join(linked, "dev-servers.ts"), listRequest(join(scratch, "servers"))],
    { encoding: "utf8" },
  );
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), []);
});
