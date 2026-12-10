import assert from "node:assert/strict";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { makeWorkspaceHost } from "../desktop/fixture-host.mjs";

test("usage screen refreshes the selected subscription with a metadata-only CLI and reports unavailable windows", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const tool = join(backend.root, "quota-command");
  await writeFile(
    tool,
    '#!/bin/sh\n[ "$1" = "usage" ] || exit 41\nprintf "Gemini Pro\\tfive hour\\t74%%\\t2031-01-01T00:00:00Z\\n"\n',
  );
  await chmod(tool, 0o700);
  const app = mountDesktop(await buildDesktop(), backend);
  t.after(app.close);
  await app.click("Usage");
  await app.field("Subscription runner", "gemini");
  await app.click("Refresh subscription limits");
  await app.find(
    () => app.doc.body.textContent.includes("gemini · Gemini Pro/five-hour · 26%"),
    "quota returned by selected CLI",
  );
  assert.match(app.doc.body.textContent, /203[01]/);
  await writeFile(tool, '#!/bin/sh\nprintf "Unsupported\\n"\n');
  await app.click("Refresh subscription limits");
  await app.find(
    () => app.doc.body.textContent.includes("No subscription window and reset time were returned."),
    "unavailable query reports an explanation",
  );
  assert.equal(backend.calls.filter((c) => c.command === "workspace_run").length, 0);
});
