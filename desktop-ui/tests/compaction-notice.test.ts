import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { applyStyles, fakeCommands, renderComponent } from "../../tests/support/ui.mjs";

const styles = resolve(import.meta.dirname, "../src/components/context-indicator.css");

test("the context ring breathes while the conversation is being compacted and holds still for reduced motion", async (t) => {
  const view = await renderComponent(t, {
    language: "en",
    setup: `import { ContextIndicator } from "./components/context-indicator";
      const session = (status, ...details) => ({
        id: status,
        status,
        activities: details.map((detail) => ({ text: "Compact", detail })),
      });
      const start = "t2e:compaction:start";
      const end = "t2e:compaction:end";`,
    component: `<>
      <ContextIndicator session={session("running", start)} />
      <ContextIndicator session={session("running", start, end)} />
      <ContextIndicator session={session("completed", start)} />
      <ContextIndicator />
    </>`,
    invoke: fakeCommands({}),
  });
  await applyStyles(view.doc, styles);
  const w = view.doc.defaultView;
  const rings = Array.from(view.doc.querySelectorAll(".context-indicator .context-ring"));
  assert.deepEqual(
    rings.map((ring) => /context-breathe/u.test(w.getComputedStyle(ring).animation)),
    [true, false, false, false],
  );
  const still = Array.from(view.doc.styleSheets)
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .filter((rule) => rule instanceof w.CSSMediaRule)
    .filter((rule) => rule.conditionText.includes("prefers-reduced-motion: reduce"))
    .flatMap((rule) => Array.from(rule.cssRules))
    .filter((rule) =>
      rule.selectorText.split(",").some((part: string) => {
        return part.trim() === ".context-indicator[data-compacting] .context-ring";
      }),
    )
    .map((rule) => rule.style.animation);
  assert.deepEqual(still, ["none"]);
});
