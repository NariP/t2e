import assert from "node:assert/strict";
import { test } from "node:test";
import { mountDesktop, waitFor } from "../../tests/desktop/dom-fixture.mjs";
import { bundleUi } from "../../tests/support/ui.mjs";

const bundle = bundleUi(`
      import { createRoot } from "react-dom/client";
      import { ScreenFallback } from "./components/ui/error-line";
      function Broken() {
        throw new Error("Importing a module script failed.");
      }
      window.caught = 0;
      window.retried = 0;
      createRoot(document.getElementById("root")).render(
        <ScreenFallback
          failed={{ ko: "화면을 그리지 못했어요.", en: "Couldn't draw this screen." }}
          onError={() => { window.caught += 1; }}
          onRetry={() => { window.retried += 1; }}
        >
          <Broken />
        </ScreenFallback>,
      );
    `);

test("a screen that fails to draw says so, reports it once and lets its owner decide the retry", async (t) => {
  const view = mountDesktop(await bundle, {});
  t.after(() => view.close());
  const w = view.doc.defaultView;
  const retry = await waitFor(() => view.doc.querySelector("button"), "retry button", {
    doc: view.doc,
    timeout: 5000,
  });
  assert.match(view.doc.body.textContent, /Importing a module script failed/);
  assert.equal(w.caught, 1, "the owner hears about the failure");
  retry.click();
  assert.equal(w.retried, 1, "the owner's retry runs instead of drawing the broken part again");
});
