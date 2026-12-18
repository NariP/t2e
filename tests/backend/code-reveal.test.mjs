import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("a test profile never opens Finder to reveal a code file", async (t) => {
  const host = await makeWorkspaceHost(t);
  await writeFile(join(host.root, "notes.md"), "synthetic");
  await assert.rejects(
    host.invoke("code_view", {
      sessionId: null,
      projectId: null,
      what: "reveal",
      input: { path: "notes.md" },
    }),
    /격리된 프로필에서는 Finder를 열지 않아요/,
  );
});
