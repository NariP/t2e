import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("Enter pressed while another action finishes is sent once, unless the text changed", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {flushSync} from "react-dom";
        import {createRoot} from "react-dom/client";
        import {useHeldSubmit} from "./lib/use-held-submit";
        const root = createRoot(document.getElementById("root"));
        window.sent = [];
        function Form({busy, value}) {
          const hold = useHeldSubmit(busy, value);
          return <form onSubmit={e => {
            e.preventDefault();
            if (busy) return hold(e.currentTarget);
            window.sent.push(value);
          }} />;
        }
        window.show = props => flushSync(() => root.render(<Form {...props} />));
      `,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const view = mountDesktop(result.outputFiles[0].text, {});
  t.after(() => view.close());
  const w = view.doc.defaultView;
  const sent = () => Array.from(w.sent);
  const enter = () => view.doc.querySelector("form").requestSubmit();
  const settle = () => new Promise((done) => setTimeout(done, 20));

  w.show({ busy: true, value: "next" });
  enter();
  enter();
  await settle();
  assert.deepEqual(sent(), []);
  w.show({ busy: false, value: "next" });
  await settle();
  assert.deepEqual(sent(), ["next"]);
  w.show({ busy: true, value: "draft" });
  enter();
  w.show({ busy: true, value: "draft, still typing" });
  w.show({ busy: false, value: "draft, still typing" });
  await settle();
  w.show({ busy: true, value: "quiet" });
  w.show({ busy: false, value: "quiet" });
  await settle();
  assert.deepEqual(sent(), ["next"]);
});
