import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { computedStyles } from "../../tests/support/ui.mjs";

const sheets = ["bot-settings", "bot-home"].map((name) =>
  fileURLToPath(new URL(`../src/components/${name}.css`, import.meta.url)),
);
const settings = (t: TestContext) =>
  computedStyles(
    t,
    `<div class="bots-shell-content">
    <div class="tool-pane bots-page">
      <form class="bot-settings">
        <fieldset class="bot-tails"></fieldset>
        <fieldset class="bot-colors"></fieldset>
        <div class="bot-autonomy">
          <label><button><span></span></button><span></span></label>
        </div>
      </form>
    </div>
  </div>`,
    ...sheets,
  );

for (const group of ["bot-tails", "bot-colors"]) {
  test(`${group} wraps horizontally inside bot settings`, async (t) => {
    const style = await settings(t);
    const fieldset = style(`.bot-settings fieldset.${group}`);
    assert.equal(fieldset.display, "flex");
    assert.equal(fieldset.flexDirection, "row");
    assert.equal(fieldset.flexWrap, "wrap");
  });
}

test("the bot settings pane shrinks and scrolls within the shell", async (t) => {
  const style = await settings(t);
  const pane = style(".bots-shell-content > .tool-pane.bots-page");
  assert.equal(pane.flexGrow, "1");
  assert.equal(pane.flexShrink, "1");
  assert.equal(pane.flexBasis, "0%");
  assert.equal(pane.minHeight, "0px");
  assert.equal(pane.overflow, "auto");
});

test("only the autonomy label text stacks vertically, leaving the control indicator alone", async (t) => {
  const style = await settings(t);
  const text = style('.bot-autonomy label > :is(span, [data-inline="span"])');
  assert.equal(text.flexDirection, "column");
  assert.notEqual(style(".bot-autonomy button span").flexDirection, "column");
});
