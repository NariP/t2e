import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { closesPanel } from "../src/lib/close-target.ts";

test("⌘W closes the side panel only when no conversation tab is in front of it", () => {
  const { document } = new JSDOM(
    '<div class="desk-pane"><input id="chat"></div><div id="workbench-panel"><input id="panel"></div>',
  ).window;
  const focus = (id: string) => document.getElementById(id)?.focus();
  focus("chat");
  assert.equal(closesPanel(document), false);
  focus("panel");
  assert.equal(closesPanel(document), true);
  document.querySelector(".desk-pane")?.remove();
  assert.equal(closesPanel(document), true);
});
