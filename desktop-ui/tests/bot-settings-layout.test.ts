import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

const css = ["bot-settings", "bot-home"]
  .map((name) => readFileSync(new URL(`../src/components/${name}.css`, import.meta.url), "utf8"))
  .join("\n");
const { window } = new JSDOM(`<style>${css}</style>
  <div class="bots-shell-content">
    <div class="tool-pane bots-page">
      <form class="bot-settings">
        <fieldset class="bot-tails"></fieldset>
        <fieldset class="bot-colors"></fieldset>
        <div class="bot-autonomy">
          <label><button><span></span></button><span></span></label>
        </div>
      </form>
    </div>
  </div>`);

function style(selector: string) {
  const element = window.document.querySelector(selector);
  assert.ok(element, selector);
  return window.getComputedStyle(element);
}

for (const group of ["bot-tails", "bot-colors"]) {
  test(`${group} wraps horizontally inside bot settings`, () => {
    const fieldset = style(`.bot-settings fieldset.${group}`);
    assert.equal(fieldset.display, "flex");
    assert.equal(fieldset.flexDirection, "row");
    assert.equal(fieldset.flexWrap, "wrap");
  });
}

test("the bot settings pane shrinks and scrolls within the shell", () => {
  const pane = style(".bots-shell-content > .tool-pane.bots-page");
  assert.equal(pane.flexGrow, "1");
  assert.equal(pane.flexShrink, "1");
  assert.equal(pane.flexBasis, "0%");
  assert.equal(pane.minHeight, "0px");
  assert.equal(pane.overflow, "auto");
});

test("only the autonomy label text stacks vertically, leaving the control indicator alone", () => {
  const text = style('.bot-autonomy label > :is(span, [data-inline="span"])');
  assert.equal(text.flexDirection, "column");
  assert.notEqual(style(".bot-autonomy button span").flexDirection, "column");
});
