import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "./dom-fixture.mjs";

async function render(t, component, invoke, setup = "") {
  const src = resolve("desktop-ui/src");
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { act, StrictMode } from "react";
        import { createRoot } from "react-dom/client";
        ${setup}
        window.IS_REACT_ACT_ENVIRONMENT = true;
        const root = createRoot(document.getElementById("root"));
        window.flush = act;
        window.closePanel = () => act(async () => root.unmount());
        window.ready = act(async () => root.render(<StrictMode>${component}</StrictMode>));
      `,
    },
    alias: { "@": src },
    bundle: true,
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"development"', "import.meta.env.DEV": "false" },
  });
  const view = mountDesktop(result.outputFiles[0].text, { invoke });
  t.after(() => view.close());
  const w = view.doc.defaultView;
  await w.ready;
  return w;
}

test("system status runs once per click burst, retries after a failure and closes mid-request", async (t) => {
  const calls = [];
  const w = await render(
    t,
    '<LocalConnector service="system" org="fixture" />',
    async (command) => {
      assert.equal(command, "system_status");
      const call = Promise.withResolvers();
      calls.push(call);
      return call.promise;
    },
    'import { LocalConnector } from "./components/local-connector";',
  );
  const button = w.document.querySelector("button");
  await w.flush(async () => {
    button.click();
    button.click();
  });
  assert.equal(calls.length, 1);
  assert.equal(button.disabled, true);
  await w.flush(async () => calls[0].reject(new Error("읽기에 실패했어요.")));
  assert.ok(w.document.querySelector('[role="alert"]')?.closest(".error-line"));
  await w.flush(async () => button.click());
  await w.flush(async () => calls[1].resolve({ batteryPercent: 76 }));
  assert.match(w.document.body.textContent, /76%/);
  assert.ok(!w.document.querySelector('[role="alert"]'));
  await w.flush(async () => button.click());
  await w.closePanel();
  await w.flush(async () => calls[2].reject(new Error("closed")));
  assert.equal(w.document.body.textContent, "");
});

test("closing a panel prevents late error feedback and stale execution", async (t) => {
  const w = await render(
    t,
    "<Panel />",
    undefined,
    `
    import { useAction } from "./lib/use-action";
    function Panel(){
      const {run} = useAction("");
      return <button onClick={() => {
        window.start = () => run(() => new Promise((_, reject) => {
          window.reject = reject;
        }), () => {
          window.reported = true;
          return "failed";
        });
        window.pending = window.start();
      }}>Run</button>;
    }
  `,
  );
  await w.flush(async () => w.document.querySelector("button").click());
  const reject = w.reject;
  await w.closePanel();
  reject(new Error("closed"));
  await w.pending;
  void w.start();
  assert.equal(w.reported, undefined);
  assert.equal(w.reject, reject);
});
