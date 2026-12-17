import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

for (const [name, width, inset] of [
  ["today-briefing", "820px", "18px"],
  ["bot-tasks", "780px", "16px"],
]) {
  const css = readFileSync(
    new URL("../src/components/composer-strip.css", import.meta.url),
    "utf8",
  );
  const { window } = new JSDOM(`
    <style>
      .rounded-md { border-radius: 8px; }
      .shadow-xs { box-shadow: 0 1px 2px var(--border); }
      ${css}
    </style>
    <div class="composer-strip ${name}-bar">
      <button data-slot="popover-trigger" class="rounded-md shadow-xs" aria-expanded="false">
        <span>Label</span><svg class="lucide"></svg>
      </button>
    </div>
  `);

  test(`${name} aligns the tray with the composer width and corner insets`, () => {
    const bar = window.document.querySelector(`.${name}-bar`);
    assert.ok(bar);
    const style = window.getComputedStyle(bar);
    assert.equal(style.width, "100%");
    assert.equal(style.maxWidth, width);
    assert.equal(style.marginBottom, "0px");
    assert.equal(style.paddingLeft, inset);
    assert.equal(style.paddingRight, inset);
    assert.equal(style.boxSizing, "border-box");
    assert.equal(style.gap, "4px");
    if (name === "bot-tasks") assert.equal(style.flexShrink, "0");
  });

  test(`${name} docks the trigger flush against the composer and rotates its chevron`, () => {
    const button = window.document.querySelector(`.${name}-bar > button`);
    const icon = button?.querySelector("svg:last-child");
    assert.ok(button && icon);
    const style = window.getComputedStyle(button);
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
    assert.equal(window.getComputedStyle(icon).transition, "transform 150ms ease");
    assert.notEqual(window.getComputedStyle(icon).transform, "rotate(180deg)");
    button.setAttribute("aria-expanded", "true");
    assert.equal(window.getComputedStyle(icon).transform, "rotate(180deg)");
  });
}
