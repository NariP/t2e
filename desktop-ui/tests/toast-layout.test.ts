import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const toast = readFileSync(new URL("../src/components/ui/toast.css", import.meta.url), "utf8");
const errorLine = readFileSync(
  new URL("../src/components/ui/error-line.css", import.meta.url),
  "utf8",
);

function rule(css: string, selector: string) {
  const match = css
    .split("}")
    .map((block) => block.split("{"))
    .find(([name]) => name?.trim() === selector);
  assert.ok(match?.[1], selector);
  return match[1].trim();
}

test("expanded toasts grow beyond their measured height when details open", () => {
  const expanded = rule(
    toast,
    '[data-sonner-toast][data-mounted="true"][data-expanded="true"].ui-toast',
  );
  assert.match(expanded, /(?:^|;)\s*height:\s*auto;/u);
  assert.match(expanded, /min-height:\s*var\(--initial-height\);/u);
});

test("styled toasts keep padding and align the icon with the first line", () => {
  const styled = '[data-sonner-toast][data-styled="true"].ui-toast';
  const box = rule(toast, styled);
  assert.match(box, /padding:\s*14px 16px;/u);
  assert.match(box, /align-items:\s*flex-start;/u);
  assert.match(box, /gap:\s*10px;/u);
  assert.match(rule(toast, `${styled} [data-icon]`), /margin-top:\s*2px;/u);
  assert.match(rule(toast, `${styled} [data-content]`), /gap:\s*4px;/u);
});

test("long error details scroll within a bounded area", () => {
  const pre = rule(errorLine, ".error-detail pre");
  assert.match(pre, /max-height:\s*180px;/u);
  assert.match(pre, /overflow-y:\s*auto;/u);
});
