import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const src = new URL("../src/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, src), "utf8");
const { parseSync, traverse } = createRequire(import.meta.url)("@babel/core");
test("icon buttons share exactly two scales and phone targets keep the same glyphs", () => {
  const doc = new JSDOM("<!doctype html><html><body></body></html>").window;
  const style = doc.document.createElement("style");
  style.textContent = read("components/ui/icon-buttons.css");
  doc.document.head.append(style);
  const tokens = doc.getComputedStyle(doc.document.documentElement);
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
    assert.equal(tokens.getPropertyValue(`--icon-${key}`).trim(), value, key);
  }
  assert.match(style.textContent, /\.remote-app[^{]*\{[^}]*var\(--icon-touch\)/u);
  assert.match(style.textContent, /:focus-visible[^{]*\{[^}]*outline:/u);
  assert.match(read("components/ui/button.tsx"), /data-icon-button=/u);
  const dashboard = [...read("dashboard.css").matchAll(/@import "\.\/([^"]+)";/gu)];
  assert.ok(dashboard.length);
  assert.doesNotMatch(
    dashboard.map(([, file]) => read(file)).join("\n"),
    /\.topbar-right\s*\{[^}]*gap:/u,
  );
  doc.close();
});

test("the phone composer keeps its tools on one row with tighter cells and a smaller send button", () => {
  const doc = new JSDOM("<!doctype html><html><body></body></html>").window;
  const style = doc.document.createElement("style");
  style.textContent = read("components/ui/icon-buttons.css");
  doc.document.head.append(style);
  const tokens = doc.getComputedStyle(doc.document.documentElement);
  for (const [key, value] of Object.entries({
    "phone-cell": "32px",
    "phone-glyph": "18px",
    "phone-primary": "28px",
  })) {
    assert.equal(tokens.getPropertyValue(`--icon-${key}`).trim(), value, key);
  }
  doc.close();
  const dock = /\.remote-compose-dock \.compact-composebar/u.source;
  assert.match(
    style.textContent,
    new RegExp(`${dock}\\s*\\{[^}]*--icon-button-size: var\\(--icon-phone-cell\\)`, "u"),
  );
  assert.match(
    style.textContent,
    new RegExp(
      `${dock} \\[data-icon-primary\\]\\s*\\{[^}]*--icon-button-size: var\\(--icon-phone-primary\\)`,
      "u",
    ),
  );
  assert.match(
    style.textContent,
    /\.remote-app :is\(\.message-feedback-actions, \.notice-card-actions\)\s*\{[^}]*--icon-small-cell: var\(--icon-phone-cell\);[^}]*--icon-small-inset:/u,
  );
  const phone = read("components/remote.css");
  assert.match(
    phone,
    /\.remote-compose-dock \.today-composer > \.today-composebar\.compact-composebar\s*\{[^}]*flex-wrap: nowrap/u,
  );
  assert.match(
    phone,
    /\.remote-compose-dock \.compact-composebar > \.composer-model-group\s*\{[^}]*min-width: 0/u,
  );
  assert.match(
    phone,
    /\.remote-drawer footer > :is\(small, \[data-inline="small"\]\)\s*\{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis/u,
  );
  assert.match(
    style.textContent,
    /\.remote-app \.capture-shortcuts\s*\{[^}]*--icon-button-size: var\(--icon-phone-cell\)/u,
  );
  assert.match(
    phone,
    /\.remote-app \.capture-shortcuts \[data-slot="button"\]:not\(\[data-icon-button\]\)\s*\{[^}]*padding-inline: 8px/u,
  );
});

test("history and date are separated by one group gap without resizing the composer drawers", () => {
  assert.match(
    read("shell-layout.css"),
    /\.compact-shell \.header-date\s*\{[^}]*margin-left: var\(--icon-group\)/u,
  );
  const strip = read("components/composer-strip.css");
  assert.match(strip, /\.composer-strip\s*\{[^}]*gap: 4px/u);
  assert.match(
    strip,
    /\.composer-strip > \[data-slot="popover-trigger"\]\s*\{[^}]*height: 26px;\s*padding: 0 9px;\s*gap: 4px/u,
  );
});

test("a fold toggle is not painted as active and the vertical menu keeps its larger target", () => {
  const css = read("components/ui/icon-buttons.css");
  assert.doesNotMatch(css, /(?<!\[aria-haspopup\])\[aria-expanded="true"\]/u);
  assert.match(css, /\.sidebar \.nav-item \{\s*width: 36px;\s*height: 32px;/u);
});

test("icon buttons have names and cannot set private glyph or cell sizes", () => {
  const failures: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    const code = read(file);
    if (!code.includes("<Button")) continue;
    const ast = parseSync(code, {
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["typescript", "jsx"] },
    });
    const icons = new Set<string>();
    traverse(ast, {
      ImportDeclaration({
        node,
      }: { node: { source: { value: string }; specifiers: { local: { name: string } }[] } }) {
        if (node.source.value === "lucide-react")
          for (const item of node.specifiers) icons.add(item.local.name);
      },
      JSXElement(path: {
        node: { start: number; end: number; openingElement: { start: number; end: number } };
      }) {
        const { openingElement: tag, end } = path.node;
        const start = code.slice(tag.start, tag.end);
        if (!/^<Button\s/u.test(start)) return;
        const contents = code.slice(tag.end, end);
        const single = contents.match(/^\s*<(\w+)[^<>]*\/>\s*<\/Button>$/u)?.[1];
        const isIcon = /\bsize=(?:"icon(?:-xs|-sm|-lg)?"|\{[^}]*"icon[^"]*")/u.test(start);
        if (!isIcon) {
          if (single && icons.has(single)) failures.push(`${file} ${single} needs an icon size`);
          return;
        }
        if (
          !start.includes("aria-label=") ||
          /\b(?:size|strokeWidth)=/u.test(contents) ||
          /\b(?:w|h|size)-\d/u.test(start) ||
          /style=\{[^}]*\b(?:width|height):/u.test(start)
        )
          failures.push(`${file} ${start.slice(0, 60)}`);
      },
    });
  }
  assert.deepEqual(failures, []);
});

test("screen styles cannot reintroduce icon-button dimensions or stroke overrides", () => {
  const violations: string[] = [];
  const iconSelector =
    /\[data-icon-button|\[data-size=["']icon|\.(?:app-history|topbar-right|session-pane-heading|bot-pane-actions|message-feedback-actions|notice-card-actions|browser-toolbar|workbench-tabs|compact-composebar|failed-message-actions)\b[^,]*\bbutton(?:\b[^,]*)?$|\.(?:energy-trigger|context-indicator|composer-tools-trigger|voice-input-trigger|panel-reopen|project-nav-toggle|attachment-remove|journal-brief-remove)\b/u;
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".css") || file === "components/ui/icon-buttons.css") continue;
    for (const [, selectors, body] of read(file).matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      if (!selectors || !body || !iconSelector.test(selectors.trim())) continue;
      if (
        /(?:^|;)\s*(?:(?:min-|max-)?(?:height|width)|stroke-width|inline-size|block-size)\s*:\s*[0-9.]/u.test(
          body,
        )
      )
        violations.push(`${file} ${selectors.trim()}`);
    }
  }
  assert.deepEqual(violations, []);
});
