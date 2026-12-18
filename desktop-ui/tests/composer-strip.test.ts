import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("the strip caps counts, hides zero, and opens only the chosen drawer", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {ComposerStrip} from "./components/composer-strip";
        import {CountBadge} from "./components/count-badge";
        const items = ["First", "Second"].map((name,index) => ({
          name, counts: [{label:"hidden",count:0},{label:"pending",count:99+index}],
          content: close => <button onClick={close}>Close {name}</button>
        }));
        createRoot(document.getElementById("root")).render(<>
          <CountBadge count={0}/><CountBadge count={4}/><CountBadge count={145} tone="warning"/>
          <ComposerStrip items={items}/>
        </>);
      `,
    },
    alias: { "@": src },
    bundle: true,
    jsx: "automatic",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "empty" },
  });
  const view = mountDesktop(result.outputFiles[0].text, {});
  t.after(() => view.close());
  await view.button("First · pending 99");
  const badges = view.doc.querySelectorAll(".count-badge");
  assert.deepEqual(
    Array.from(badges, (el) => el.textContent),
    ["4", "99+"],
  );
  assert.equal(badges[0].dataset.tone, "default");
  assert.equal(badges[1].dataset.tone, "warning");
  assert.doesNotMatch(view.doc.body.textContent, /hidden/);
  await view.click("Second · pending 99+");
  await view.button("Close Second");
  assert.doesNotMatch(view.doc.body.textContent, /Close First/);
  await view.click("Close Second");
  await view.find(() => !view.doc.querySelector('[role="dialog"]'), "closed drawer");
});

test("the count badge never shares its background with the drawer button", () => {
  const read = (file: string) =>
    readFileSync(resolve(import.meta.dirname, "../src/components", file), "utf8");
  const fill = (css: string, selector: string) =>
    css
      .split(`${selector} {`)[1]
      ?.split("}")[0]
      .match(/background:\s*([^;]+);/u)?.[1];
  const badge = fill(read("count-badge.css"), ".count-badge");
  const strip = read("composer-strip.css");
  assert.ok(badge);
  assert.notEqual(badge, fill(strip, '.composer-strip > [data-slot="popover-trigger"]'));
  assert.notEqual(
    badge,
    fill(strip, '.composer-strip > [data-slot="popover-trigger"][aria-expanded="true"]'),
  );
});
