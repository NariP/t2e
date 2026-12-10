import assert from "node:assert/strict";
import test from "node:test";
import { activate, closeTab, panelIds, restore } from "../../src/features/workbench/panels.ts";
test("all 32 panels open once, restore valid scoped tabs, and close to the adjacent tab", () => {
  assert.equal(panelIds.length, 32);
  assert.equal(new Set(panelIds).size, 32);
  let state = restore(null);
  for (const id of panelIds) state = activate(activate(state, id), id);
  assert.deepEqual(state.tabs, panelIds);
  assert.deepEqual(restore({ tabs: ["skills", "unknown", "mcp", "skills"], active: "bad" }), {
    tabs: ["skills", "mcp"],
    active: "mcp",
  });
  assert.equal(closeTab(activate(state, "mcp"), "mcp").active, "deployments");
});
