import assert from "node:assert/strict";
import { test } from "node:test";
import { panelWidth } from "../src/lib/panel-width.ts";
test("wide panels are not capped at 720, resize to available room and fill mobile", () => {
  assert.equal(panelWidth(1100, 1800, 200), 1100);
  assert.equal(panelWidth(1100, 1200, 200), 680);
  assert.equal(panelWidth(1100, 1200, 68), 812);
  assert.equal(panelWidth(1100, 390, 0), 390);
  assert.equal(panelWidth(Number.NaN, 1800, 200), 440);
});
