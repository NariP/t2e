import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { applyStyles, computedStyles, renderComponent } from "../../tests/support/ui.mjs";

const toast = new URL("../src/components/ui/toast.css", import.meta.url);
const errorLine = new URL("../src/components/ui/error-line.css", import.meta.url);
const toastStyles = (t: TestContext) =>
  computedStyles(
    t,
    `
    <span data-sonner-toast data-mounted="true" data-styled="true" data-expanded="true"
      class="ui-toast" style="--initial-height: 72px">
      <span data-icon></span><span data-content>Fixture</span>
    </span>`,
    toast,
  );

test("expanded toasts grow beyond their measured height when details open", async (t) => {
  const style = await toastStyles(t);
  const expanded = style(".ui-toast");
  assert.equal(expanded.height, "auto");
  assert.equal(expanded.minHeight, "var(--initial-height)");
});

test("styled toasts keep padding and align the icon with the first line", async (t) => {
  const style = await toastStyles(t);
  const box = style(".ui-toast");
  assert.equal(box.padding, "14px 16px");
  assert.equal(box.alignItems, "flex-start");
  assert.equal(box.gap, "10px");
  assert.equal(style("[data-icon]").marginTop, "2px");
  assert.equal(style("[data-content]").gap, "4px");
});

test("long error details scroll within a bounded area", async (t) => {
  const { doc } = await renderComponent(t, {
    setup: 'import { ErrorDetail } from "./components/ui/error-line";',
    component: '<ErrorDetail detail={"Diagnostic".repeat(700)} />',
  });
  await applyStyles(doc, errorLine);
  const pre = doc.querySelector(".error-detail pre");
  assert.ok(pre);
  const style = doc.defaultView.getComputedStyle(pre);
  assert.equal(style.maxHeight, "180px");
  assert.equal(style.overflowY, "auto");
});
