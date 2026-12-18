import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("notice badges follow organization names and hide unknown IDs", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {flushSync} from "react-dom";
        import {NoticeAccount} from "./components/notice-service";
        import {setOrganizations} from "./lib/orgs";
        const root = createRoot(document.getElementById("root"));
        const update = name => setOrganizations([{id: "org-uuid-1", name}]);
        update("Team Alpha");
        flushSync(() => root.render(<>
          <NoticeAccount org="org-uuid-1" />
          <NoticeAccount org="unknown" />
        </>));
        window.rename = name => flushSync(() => update(name));
        window.unmount = () => root.unmount();
      `,
    },
    alias: { "@": src },
    write: false,
    bundle: true,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const view = mountDesktop(bundle.outputFiles[0].text, {});
  const w = view.doc.defaultView;
  t.after(() => {
    w.unmount();
    view.close();
  });
  const labels = () =>
    Array.from(view.doc.querySelectorAll(".notice-account-badge"), (el: Element) => el.textContent);
  assert.deepEqual(labels(), ["Team Alpha", "알 수 없는 조직"]);
  w.rename("Team Beta");
  assert.deepEqual(labels(), ["Team Beta", "알 수 없는 조직"]);
});
