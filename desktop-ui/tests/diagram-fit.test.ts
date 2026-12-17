import assert from "node:assert/strict";
import test from "node:test";
import { bestLayout, diagramBox, flowLayouts, sizedSvg } from "../src/lib/diagram-fit.ts";

const chat = diagramBox(760, 900);

test("a flowchart offers a horizontal layout first, whichever way it was written", () => {
  const vertical = "flowchart TD\nA --> B";
  const horizontal = "flowchart LR\nA --> B";
  assert.deepEqual(flowLayouts(vertical), [horizontal, vertical]);
  assert.deepEqual(flowLayouts(horizontal), [horizontal, vertical]);
  assert.deepEqual(flowLayouts("%% note\ngraph BT\nA --> B")[0], "%% note\ngraph RL\nA --> B");
  assert.deepEqual(flowLayouts("sequenceDiagram\nA->>B: LR"), ["sequenceDiagram\nA->>B: LR"]);
});

test("a chat keeps the horizontal layout unless the vertical one is clearly larger", () => {
  const long = { width: 1537, height: 265 };
  assert.equal(bestLayout(long, { width: 372, height: 1198 }, chat), long);
  const branches = { width: 600, height: 420 };
  assert.equal(bestLayout({ width: 2400, height: 300 }, branches, chat), branches);
  const phone = { width: 189, height: 787 };
  assert.equal(bestLayout({ width: 1109, height: 189 }, phone, diagramBox(340, 800)), phone);
});

test("a rendered diagram carries its own size so it is never stretched", () => {
  const raw = '<svg id="a" width="100%" viewBox="0 0 189.2 787" style="x"><rect width="5"/></svg>';
  const { svg, width, height } = sizedSvg(raw);
  assert.deepEqual([width, height], [190, 787]);
  assert.match(svg, /^<svg width="190" height="787" id="a" viewBox="0 0 189.2 787" style="x">/u);
  assert.match(svg, /<rect width="5"\/>/u);
  assert.equal(sizedSvg("<svg></svg>").width, 0);
});
