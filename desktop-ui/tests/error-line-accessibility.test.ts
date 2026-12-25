import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop, waitFor } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { createRoot } from "react-dom/client";
      import { ErrorLine } from "./components/ui/error-line";
      import { needsAccessibility } from "./lib/error-text";
      const root = createRoot(document.getElementById("root"));
      window.needsAccessibility = needsAccessibility;
      window.show = (error) =>
        root.render(
          <ErrorLine
            error={error}
            failed={{ ko: "앱을 조작하지 못했어요.", en: "Could not control the app." }}
          />,
        );
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty", ".webp": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.MODE": '"test"',
    "import.meta.env.DEV": "false",
  },
}).then((r) => r.outputFiles[0].text);

test("an error about the missing Accessibility permission offers to open that setting, and no other error does", async (t) => {
  const called: string[] = [];
  const view = mountDesktop(
    await bundle,
    {
      invoke: async (command: string) => {
        called.push(command);
        return null;
      },
    },
    { language: "en" },
  );
  t.after(() => view.close());
  const w = view.doc.defaultView;
  const offer = () =>
    [...view.doc.querySelectorAll("button")].find(
      (button) => button.textContent === "Open Accessibility Settings",
    );
  const shown = (text: string) =>
    waitFor(() => view.doc.body.textContent.includes(text), text, { doc: view.doc });

  w.show("Permission denied (os error 13)");
  await shown("Could not control the app.");
  assert.ok(!offer());

  w.show({ code: "PERM_DENIED", message: "denied" });
  const button = await waitFor(offer, "accessibility offer", { doc: view.doc });
  button.click();
  await waitFor(() => called.includes("open_accessibility_settings"), "settings opened", {
    doc: view.doc,
  });

  for (const error of [
    "PERM_DENIED",
    new w.Error("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"),
    "Enable T2E in System Settings -> Privacy & Security -> Accessibility.",
    { error: { code: "PERM_DENIED" } },
  ])
    assert.equal(w.needsAccessibility(error), true, String(error));
  for (const error of ["Permission denied (os error 13)", new w.Error("offline"), null, 404])
    assert.equal(w.needsAccessibility(error), false, String(error));
});
