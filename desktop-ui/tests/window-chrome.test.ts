import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { renderComponent } from "../../tests/support/ui.mjs";
import { applyWindowChrome, isMacDesktopOverlay } from "../src/lib/window-chrome.ts";

const main = { tauri: true, remote: false, pet: false, platform: "MacIntel" };

test("only a local macOS Tauri main window uses the overlay", () => {
  assert.equal(isMacDesktopOverlay(main), true);
  assert.equal(isMacDesktopOverlay({ ...main, platform: "Mozilla/5.0 (macOS)" }), true);
  for (const override of [
    { tauri: false },
    { remote: true },
    { pet: true },
    { platform: "Win32" },
    { platform: "Linux x86_64" },
    { platform: "" },
  ]) {
    assert.equal(isMacDesktopOverlay({ ...main, ...override }), false, JSON.stringify(override));
  }
});

test("applying and clearing window chrome updates only the root overlay attribute", () => {
  const { document } = new JSDOM("<!doctype html><html data-theme='dark'></html>").window;
  const root = document.documentElement;
  applyWindowChrome(document, true);
  assert.equal(root.dataset.windowChrome, "macos-overlay");
  assert.equal(root.getAttribute("data-window-chrome"), "macos-overlay");
  applyWindowChrome(document, false);
  assert.equal(root.hasAttribute("data-window-chrome"), false);
  assert.equal(root.dataset.theme, "dark");
});

const layout = [
  "shell-layout",
  "app/brand",
  "app/sidebar",
  "components/workbench",
  "components/today-notices",
  "components/bot-roster",
]
  .map((name) => readFileSync(new URL(`../src/${name}.css`, import.meta.url), "utf8"))
  .join("\n");
const iconStyles = readFileSync(
  new URL("../src/components/ui/icon-buttons.css", import.meta.url),
  "utf8",
);
const { window } = new JSDOM(`<style>${layout}</style><style>${iconStyles}</style>`);
const tokens = window.getComputedStyle(window.document.documentElement);
const cell = Number.parseFloat(tokens.getPropertyValue("--icon-cell"));
const rules = Array.from(window.document.styleSheets[0].cssRules);
const desktop = "(min-width: 701px)";
const narrow = "(max-width: 700px)";
const overlay = ':root[data-window-chrome="macos-overlay"]';
const topbar = ".compact-shell .main-shell > .topbar";
const panel = ".workbench:has(.compact-shell) > .workbench-panel";

function style(selector: string, media?: string) {
  const scoped = media
    ? rules.flatMap((rule) => {
        if (rule instanceof window.CSSMediaRule && rule.conditionText === media)
          return Array.from(rule.cssRules);
        return [];
      })
    : rules;
  const match = scoped.find(
    (rule) =>
      rule instanceof window.CSSStyleRule &&
      rule.selectorText.split(",").some((part) => part.trim() === selector),
  );
  assert.ok(
    match instanceof window.CSSStyleRule,
    `Missing ${selector} in ${media ?? "base styles"}`,
  );
  return match.style;
}

test("the overlay header centers its date and actions on the macOS traffic lights", () => {
  const source = readFileSync(new URL("../../src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.match(source, /\.traffic_light_position\(tauri::LogicalPosition::new\(14\.0, 20\.0\)\)/u);
  const lightsCenter = 16;
  const bar = style(topbar);
  const inset = style(`${overlay} ${topbar}`);
  assert.equal(
    (Number.parseFloat(bar.height) - Number.parseFloat(inset.paddingBottom)) / 2,
    lightsCenter,
  );
  const reopen = ".workbench:has(.compact-shell) > .panel-reopen";
  assert.equal(Number.parseFloat(style(`${overlay} ${reopen}`).top) + cell / 2, lightsCenter);
});

test("the compact topbar fits 28px actions and reserves space for reopening the panel", () => {
  const bar = style(topbar);
  assert.equal(bar.height, "40px");
  assert.equal(bar.minHeight, "40px");
  const reopen = style(".workbench:has(.compact-shell) > .panel-reopen");
  assert.equal(reopen.top, "6px");
  assert.equal(reopen.right, "8px");
  assert.equal(cell, 28);
  assert.equal(
    style(`.workbench:has(> .panel-reopen) ${topbar}`).paddingRight,
    "calc(8px + var(--icon-cell) + var(--icon-group))",
  );
  assert.equal(style(".compact-shell .topbar-right").gap, "var(--icon-gap)");
  assert.equal(style(".app-history").gap, "var(--icon-gap)");
  assert.match(iconStyles, /width: var\(--icon-button-size\);/u);
  assert.match(iconStyles, /height: var\(--icon-button-size\);/u);
});

test("the desktop rail and both panel modes start below the same 40px header", () => {
  assert.equal(style(`${overlay} .workbench .compact-shell .sidebar`, desktop).paddingTop, "40px");
  assert.equal(style(`${overlay} .compact-shell .sidebar-heading::before`, desktop).height, "40px");
  const rail = Number.parseFloat(style(".compact-shell.icon-rail .sidebar", desktop).width);
  const inset = Number.parseFloat(style(`${overlay} ${topbar}`, desktop).paddingLeft);
  assert.equal(rail + inset, 88, "the date stays clear of the traffic lights");
  for (const selector of [
    panel,
    ".workbench.panel-expanded:has(.compact-shell) > .workbench-panel",
  ]) {
    const pane = style(selector, desktop);
    assert.equal(pane.marginTop, "40px");
    assert.equal(pane.height, "calc(100dvh - 44px)");
  }
});

test("the icon rail is 44px wide and everything in it fits", () => {
  const rail = ".compact-shell.icon-rail";
  assert.equal(style(`${rail} .sidebar`, desktop).width, "44px");
  assert.equal(style(`${rail} .main-shell`, desktop).marginLeft, "44px");
  assert.equal(
    style(".workbench:has(.compact-shell)", desktop).getPropertyValue("--sidebar-size"),
    "44px",
  );
  assert.equal(style(`${rail} .rail-bot`, desktop).width, "36px");
  assert.equal(style(`${rail} .nav-item`, desktop).marginInline, "auto");
  assert.ok(cell <= 44);
});

test("every rail entry, Quick find and Browser included, draws the shared icon at the size the stylesheet sets", async (t) => {
  const view = await renderComponent(t, {
    language: "en",
    setup: `
      import App from "./App";
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{ id: "personal", name: "Personal" }]);
    `,
    component: "<App />",
    invoke: async (command: string) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "workspace_query") return { revision: "1", rows: {} };
      if (command === "artifact_library") return [];
      return null;
    },
  });
  const icon = (name: string) => {
    const entry = view.screen.getByRole("button", { name });
    assert.ok(entry.classList.contains("nav-item"), name);
    return Array.from(entry.querySelectorAll(".sidebar-icon > svg"), (svg) =>
      ["class", "width", "height", "stroke-width"].map((key) => svg.getAttribute(key)),
    );
  };
  assert.deepEqual(icon("Quick find"), [
    ["lucide lucide-search sidebar-icon-front", "24", "24", "2"],
  ]);
  assert.deepEqual(icon("Browser"), [["lucide lucide-globe sidebar-icon-front", "24", "24", "2"]]);
  const entries = Array.from(view.doc.querySelectorAll("#main-navigation .nav-item"));
  assert.ok(entries.length > 5);
  for (const entry of entries) {
    const sizes = Array.from(entry.querySelectorAll("svg"), (svg) => svg.parentElement?.className);
    assert.ok(sizes.length > 0, entry.getAttribute("aria-label") ?? "");
    assert.ok(sizes.every((owner) => owner?.startsWith("sidebar-icon")));
  }
});

test("menu items outside a group keep the same gap at every window width", () => {
  for (const selector of [
    ".compact-shell .sidebar-navigation > .nav-item",
    ".compact-shell .sidebar-bottom > .nav-item + .nav-item",
  ])
    assert.equal(style(selector).marginTop, "4px", selector);
});

test("narrow windows clear the traffic lights and use the remaining height for the panel", () => {
  assert.equal(style(`${overlay} ${topbar}`, narrow).paddingLeft, "80px");
  const pane = style(panel, narrow);
  assert.equal(pane.top, "40px");
  assert.equal(pane.height, "calc(100dvh - 40px)");
});

test("dev channel bundles show a compact DEV badge after the header date", () => {
  const badge = style(':root[data-app-channel="dev"] .compact-shell .header-date::after');
  assert.equal(badge.content, '"DEV"');
});
