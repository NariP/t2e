import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { fakeCommands, renderComponent } from "../../tests/support/ui.mjs";

const src = new URL("../src/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, src), "utf8");
const spaced = (text: string) => text.replace(/\s+/gu, " ").trim();

function stylesheet(css: string) {
  const { window } = new JSDOM(`<!doctype html><html><head><style>${css}</style></head></html>`);
  const top = Array.from(window.document.styleSheets[0].cssRules);
  const styleRules = (media?: string) =>
    (media
      ? top.flatMap((rule) =>
          rule instanceof window.CSSMediaRule && rule.conditionText === media
            ? Array.from(rule.cssRules)
            : [],
        )
      : top
    ).filter((rule) => rule instanceof window.CSSStyleRule);
  return {
    tokens: window.getComputedStyle(window.document.documentElement),
    selectors: (media?: string) => styleRules(media).map((rule) => spaced(rule.selectorText)),
    declared(selector: string, media?: string) {
      const match = styleRules(media).find((rule) => spaced(rule.selectorText) === selector);
      assert.ok(match, `Missing ${selector} in ${media ?? "base styles"}`);
      return match.style;
    },
    ending(end: string) {
      return styleRules()
        .filter((rule) => spaced(rule.selectorText).endsWith(end))
        .map((rule) => rule.style);
    },
    close: () => window.close(),
  };
}

const icons = () => stylesheet(read("components/ui/icon-buttons.css"));
const shared =
  ":root :is( [data-icon-button], .compact-composebar > .select-trigger, .compact-shell .sidebar .nav-item )";

test("icon buttons share exactly two scales and phone targets keep the same glyphs", async (t) => {
  const sheet = icons();
  t.after(sheet.close);
  for (const [key, value] of Object.entries({
    cell: "28px",
    glyph: "16px",
    "small-cell": "24px",
    "small-glyph": "14px",
    stroke: "1.75",
    gap: "2px",
    group: "8px",
    touch: "44px",
  })) {
    assert.equal(sheet.tokens.getPropertyValue(`--icon-${key}`).trim(), value, key);
  }
  const phone = sheet.declared(":root:has(.remote-app)");
  assert.equal(phone.getPropertyValue("--icon-cell"), "var(--icon-touch)");
  assert.equal(phone.getPropertyValue("--icon-small-cell"), "var(--icon-touch)");
  assert.equal(phone.getPropertyValue("--icon-glyph"), "");
  const focused = sheet.ending(":focus-visible");
  assert.equal(focused.length, 1);
  assert.equal(focused[0]?.getPropertyValue("outline"), "2px solid var(--ring)");
  const imported = [...read("dashboard.css").matchAll(/@import "\.\/([^"]+)";/gu)];
  assert.ok(imported.length);
  const dashboard = stylesheet(imported.map(([, file]) => read(file ?? "")).join("\n"));
  t.after(dashboard.close);
  const bars = dashboard.ending(".topbar-right");
  assert.ok(bars.length > 0);
  assert.deepEqual(
    bars.map((style) => style.getPropertyValue("gap")),
    bars.map(() => ""),
  );
  const view = await renderComponent(t, {
    setup: `import { Button } from "./components/ui/button";`,
    component: `<>
      <Button size="icon" aria-label="Regular" />
      <Button size="icon-sm" aria-label="Compact" />
      <Button size="icon-xs" aria-label="Small" />
      <Button size="sm" aria-label="Text">Save</Button>
    </>`,
    invoke: fakeCommands({}),
  });
  assert.deepEqual(
    ["Regular", "Compact", "Small", "Text"].map((name) => {
      const button = view.screen.getByRole("button", { name });
      return [button.getAttribute("data-icon-button"), button.getAttribute("title")];
    }),
    [
      ["regular", "Regular"],
      ["regular", "Compact"],
      ["small", "Small"],
      [null, null],
    ],
  );
});

test("the phone composer keeps its tools on one row with tighter cells and a smaller send button", (t) => {
  const sheet = icons();
  t.after(sheet.close);
  for (const [key, value] of Object.entries({
    "phone-cell": "32px",
    "phone-glyph": "18px",
    "phone-primary": "28px",
  })) {
    assert.equal(sheet.tokens.getPropertyValue(`--icon-${key}`).trim(), value, key);
  }
  const dock = ":root .remote-compose-dock .compact-composebar";
  const size = (selector: string) =>
    sheet.declared(selector).getPropertyValue("--icon-button-size");
  assert.equal(size(dock), "var(--icon-phone-cell)");
  assert.equal(size(`${dock} [data-icon-primary]`), "var(--icon-phone-primary)");
  assert.equal(size(":root .remote-app .capture-shortcuts"), "var(--icon-phone-cell)");
  const actions = sheet.declared(
    ":root .remote-app :is(.message-feedback-actions, .notice-card-actions)",
  );
  assert.equal(actions.getPropertyValue("--icon-small-cell"), "var(--icon-phone-cell)");
  assert.ok(actions.getPropertyValue("--icon-small-inset"));
  const phone = stylesheet(read("components/remote.css"));
  t.after(phone.close);
  const declared = (selector: string, property: string) =>
    phone.declared(selector).getPropertyValue(property);
  assert.equal(
    declared(
      ".remote-compose-dock .today-composer > .today-composebar.compact-composebar",
      "flex-wrap",
    ),
    "nowrap",
  );
  assert.equal(
    declared(".remote-compose-dock .compact-composebar > .composer-model-group", "min-width"),
    "0px",
  );
  const note = '.remote-drawer footer > :is(small, [data-inline="small"])';
  assert.equal(declared(note, "white-space"), "nowrap");
  assert.equal(declared(note, "text-overflow"), "ellipsis");
  assert.equal(
    declared(
      '.remote-app .capture-shortcuts [data-slot="button"]:not([data-icon-button])',
      "padding-inline",
    ),
    "8px",
  );
});

test("a fold toggle is not painted as active and the vertical menu keeps its larger target", (t) => {
  const sheet = icons();
  t.after(sheet.close);
  const expanded = [...sheet.selectors(), ...sheet.selectors("(min-width: 701px)")]
    .flatMap((selector) => selector.match(/(?:\[aria-haspopup\])?\[aria-expanded="true"\]/gu) ?? [])
    .sort();
  assert.deepEqual(expanded, ['[aria-haspopup][aria-expanded="true"]']);
  const active = sheet.declared(
    `${shared}:is( [aria-pressed="true"], [aria-haspopup][aria-expanded="true"], [aria-current="page"], [data-state="open"], .active )`,
  );
  assert.equal(active.getPropertyValue("background"), "var(--sidebar-accent)");
  const menu = sheet.declared(":root .compact-shell .sidebar .nav-item", "(min-width: 701px)");
  assert.deepEqual([menu.width, menu.height], ["36px", "32px"]);
});
