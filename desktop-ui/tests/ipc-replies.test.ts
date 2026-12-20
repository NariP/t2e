import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { playback } from "../../addons/youtube-player/ui/page-replies.ts";
import { manageServers } from "../../integrations/agent-bridge/dev-servers.ts";
import { readServerReply } from "../src/lib/dev-server-reply.ts";
import { workflowOptions } from "../src/lib/github-action-options.ts";

test("development server list, stop and remove preserve the helper's respective replies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-server-contract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = "11111111-2222-4333-8444-555555555555";
  const sessionId = "session";
  await writeFile(
    join(root, `${id}.json`),
    JSON.stringify({
      id,
      sessionId,
      cwd: root,
      label: "Fixture server",
      identity: "",
      startedAt: "2026-01-02",
    }),
  );
  for (const action of ["list", "stop", "remove"] as const) {
    const result = await manageServers({ root, sessionId, action, id, command: "", cwd: root });
    assert.deepEqual(readServerReply(action, result), result, action);
  }
});

test("the playback reply preserves a null video ID from a page without the query parameter", () => {
  const value = { ready: true, paused: true, videoId: null, thumbnail: "", duration: 0 };
  assert.deepEqual(playback.parse(value), value);
});

test("GitHub workflow input choices can come from numeric and boolean YAML values", () => {
  assert.deepEqual(workflowOptions([18, true, "current"]), [18, true, "current"]);
  assert.equal(workflowOptions(null), null);
});
