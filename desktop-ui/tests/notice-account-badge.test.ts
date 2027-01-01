import assert from "node:assert/strict";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { bundleUi } from "../../tests/support/ui.mjs";

test("notice badges follow organization names and hide unknown IDs", async (t) => {
  const bundle = await bundleUi(`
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
      `);
  const view = mountDesktop(bundle, {});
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
