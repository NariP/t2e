import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { panelIds } from "../../src/features/workbench/panels.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("all 32 right panel destinations open while the conversation and its unsent draft stay mounted", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "workbench-fixture");
  await mkdir(repo);
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.click("Workspace");
  await ui.click("Connect folder");
  await ui.field("Folder path", repo);
  await ui.click("Save");
  await ui.button("workbench-fixture");
  await ui.click("New conversation");
  await ui.field("Name", "Right side");
  await ui.click("Save");
  const input = await ui.field("Message", "Unsent draft");
  for (const id of panelIds) {
    await ui.field("Work panel", id);
    await ui.find(() => ui.doc.querySelector(`[role="tabpanel"][data-panel="${id}"]`), id);
    assert.equal(
      ui.doc.querySelectorAll('[aria-label="Open panels"] > [role="tab"][aria-selected="true"]')
        .length,
      1,
    );
    assert.equal(input.isConnected, true);
    assert.equal(input.value, "Unsent draft");
    assert.equal(ui.doc.location.hash, "#workspace");
  }
  assert.equal(ui.doc.querySelectorAll('[aria-label="Open panels"] > [role="tab"]').length, 32);
  await ui.click("Close current panel");
  await ui.find(
    () => ui.doc.querySelector('[role="tabpanel"][data-panel="tasks"]'),
    "adjacent tab",
  );
  assert.equal(ui.doc.querySelectorAll('[aria-label="Open panels"] > [role="tab"]').length, 31);
  assert.equal(
    host.calls.some((c) => c.command === "workspace_run"),
    false,
  );
});
