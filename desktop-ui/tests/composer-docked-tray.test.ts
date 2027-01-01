import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { computedStyles } from "../../tests/support/ui.mjs";

const sheet = fileURLToPath(new URL("../src/components/composer-strip.css", import.meta.url));
const trigger = (expanded: boolean) =>
  `<button data-slot="popover-trigger" class="rounded-md shadow-xs" aria-expanded="${expanded}">
    <span>Label</span><svg class="lucide"></svg>
  </button>`;
const tray = (t: TestContext, name: string) =>
  computedStyles(
    t,
    `<style>
      .rounded-md { border-radius: 8px; }
      .shadow-xs { box-shadow: 0 1px 2px var(--border); }
    </style>
    <div class="composer-strip ${name}-bar">${trigger(false)}${trigger(true)}</div>`,
    sheet,
  );

for (const [name, width, inset] of [
  ["today-briefing", "820px", "18px"],
  ["bot-tasks", "var(--chat-width)", "16px"],
]) {
  test(`${name} aligns the tray with the composer width and corner insets`, async (t) => {
    const style = (await tray(t, name))(`.${name}-bar`);
    assert.equal(style.width, "100%");
    assert.equal(style.maxWidth, width);
    assert.equal(style.marginBottom, "0px");
    assert.equal(style.paddingLeft, inset);
    assert.equal(style.paddingRight, inset);
    assert.equal(style.boxSizing, "border-box");
    assert.equal(style.gap, "4px");
    if (name === "bot-tasks") assert.equal(style.flexShrink, "0");
  });

  test(`${name} docks the trigger flush against the composer and rotates its chevron`, async (t) => {
    const styles = await tray(t, name);
    const closed = `.${name}-bar > button[aria-expanded="false"]`;
    const style = styles(closed);
    assert.equal(style.height, "26px");
    assert.equal(style.borderTopLeftRadius, "10px");
    assert.equal(style.borderTopRightRadius, "10px");
    assert.equal(style.borderBottomLeftRadius, "0px");
    assert.equal(style.borderBottomRightRadius, "0px");
    assert.equal(style.borderBottomWidth, "0px");
    assert.equal(style.boxShadow, "none");
    assert.equal(style.paddingLeft, "9px");
    assert.equal(style.paddingRight, "9px");
    assert.equal(style.gap, "4px");
    assert.equal(style.fontSize, "12px");
    assert.equal(style.fontWeight, "500");
    const icon = styles(`${closed} > svg:last-child`);
    assert.equal(icon.transition, "transform 150ms ease");
    assert.notEqual(icon.transform, "rotate(180deg)");
    assert.equal(
      styles(`.${name}-bar > button[aria-expanded="true"] > svg:last-child`).transform,
      "rotate(180deg)",
    );
  });
}

test("a conversation continues behind its drawer buttons instead of stopping above a blank band", async (t) => {
  const styles = await computedStyles(
    t,
    `<div><div class="work-transcript"></div><div class="composer-strip bot-tasks-bar"></div></div>`,
    sheet,
  );
  const bar = styles(".bot-tasks-bar");
  assert.equal(bar.marginTop, "-26px");
  assert.equal(bar.pointerEvents, "none");
  assert.match(
    readFileSync(sheet, "utf8"),
    /:has\(> \.bot-tasks-bar\) > \.work-transcript::after \{[^}]*height: 26px;/u,
  );
  assert.equal(bar.backgroundColor, "rgba(0, 0, 0, 0)");
});
