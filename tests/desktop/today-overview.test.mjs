import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("Today shows one shared scoped overview and opens the waiting project conversation", async (t) => {
  const host = await makeWorkspaceHost(t);
  const dir = join(host.root, "overview-repo");
  await mkdir(dir);
  const mutate = (request) => host.invoke("workspace_mutate", { request });
  const { id: space } = await mutate({ kind: "connectProject", path: dir, org: "personal" });
  const { id } = await mutate({ kind: "newThread", space, title: "Confirm project update" });
  await host.invoke("workspace_run", {
    request: { id, request: "fixture-approval", text: "Fixture approval request" },
    options: { runner: "claude", model: "", effort: null },
  });
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.click("Workspace");
  const overview = await ui.find(
    () => ui.doc.querySelector('[aria-label="Today overview"]'),
    "Today overview",
  );
  await ui.find(() => overview.textContent.includes("Waiting for confirmation 1"), "one waiting");
  assert.ok(overview.textContent.includes("Running 0"));
  assert.ok(overview.textContent.includes("Projects 1"));
  await ui.click("Open Confirm project update");
  await ui.button("Deny");
  await ui.click("Deny");
  await ui.click("Today");
  await ui.find(
    () =>
      ui.doc
        .querySelector('[aria-label="Today overview"]')
        ?.textContent.includes("Waiting for confirmation 0"),
    "cleared count",
  );
});
