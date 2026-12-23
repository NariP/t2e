import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { buildUi as build } from "../support/ui.mjs";
import { mountDesktop } from "./dom-fixture.mjs";

const fixture = build({
  stdin: {
    contents: `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { signals } from "./desktop-ui/src/lib/signals";
    import { call } from "./desktop-ui/src/lib/workspace";
    import { useReviewCard } from "./desktop-ui/src/components/chat-blocks/use-review-card";
    const readProbe = (id) => call("probe_review", { id });
    function Probe() {
      const { review, loadError, failure, busy, update, refresh, run, live } = useReviewCard(
        readProbe,
        "probe-1",
        { reloadOn: signals.vaultChange, reloadWhile: (r) => r.state === "draft" },
      );
      const decide = () =>
        run(
          "decide",
          async () => {
            const next = await call("probe_decide", { id: "probe-1" });
            window.afterDecideLive = live();
            update(next);
          },
          refresh,
        );
      return (
        <section aria-label="probe">
          <output id="state">{review ? review.state + ":" + review.reads : "loading"}</output>
          <output id="busy">{busy ? "busy" : "idle"}</output>
          {loadError != null && <p id="load-error">load failed</p>}
          {failure && <p id="action-error">{failure.action} failed</p>}
          <button type="button" onClick={() => void decide()}>Decide</button>
        </section>
      );
    }
    function Host() {
      const [shown, setShown] = useState(true);
      return (
        <>
          {shown && <Probe />}
          <button type="button" onClick={() => setShown(false)}>Hide</button>
        </>
      );
    }
    createRoot(document.getElementById("root")).render(<Host />);
  `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  alias: { "@": resolve("desktop-ui/src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  logLevel: "error",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
}).then((result) => result.outputFiles[0].text);

function backend({ failLoad = false } = {}) {
  const calls = [];
  const pending = [];
  let state = "draft";
  let reads = 0;
  return {
    calls,
    pending,
    setState: (next) => {
      state = next;
    },
    async invoke(command, args) {
      calls.push(command);
      if (command === "probe_review") {
        if (failLoad && reads === 0) {
          reads++;
          throw "probe_review failed: offline";
        }
        reads++;
        return { state, reads };
      }
      if (command === "probe_decide")
        return new Promise((ok, fail) => pending.push({ ok, fail, args }));
      return null;
    },
  };
}
const count = (host, command) => host.calls.filter((c) => c === command).length;
const text = (ui, id) => ui.doc.getElementById(id)?.textContent ?? null;

test("review card hook sends one decision for a double click and allows the next one only after it settles", async (t) => {
  const host = backend();
  const ui = mountDesktop(await fixture, host);
  t.after(ui.close);
  await ui.find(() => text(ui, "state") === "draft:1", "the loaded review");
  const button = await ui.button("Decide");
  button.click();
  button.click();
  await ui.find(
    () => text(ui, "busy") === "busy" && host.pending.length > 0,
    "the decision under way",
  );
  assert.equal(count(host, "probe_decide"), 1);
  assert.equal(text(ui, "busy"), "busy");
  host.setState("done");
  host.pending[0].ok({ state: "done", reads: 9 });
  await ui.find(() => text(ui, "state") === "done:9", "the decided review");
  assert.equal(text(ui, "busy"), "idle");
  (await ui.button("Decide")).click();
  await ui.find(() => host.pending.length === 2, "the next decision under way");
  assert.equal(count(host, "probe_decide"), 2);
  host.pending[1].fail("probe_decide failed: gone");
  await ui.find(() => text(ui, "action-error") === "decide failed", "the action error");
  assert.equal(text(ui, "load-error"), null);
  await ui.find(() => count(host, "probe_review") === 2, "the reread after a failed decision");
  await ui.find(
    () => text(ui, "state") === "done:2" && text(ui, "busy") === "idle",
    "the reread review on screen",
  );
  await ui.click("Hide");
  assert.equal(count(host, "probe_review"), 2);
});

test("review card hook rereads on its signal only while the record is still open", async (t) => {
  const host = backend();
  const ui = mountDesktop(await fixture, host);
  t.after(ui.close);
  await ui.find(() => text(ui, "state") === "draft:1", "the loaded review");
  const w = ui.doc.defaultView;
  w.dispatchEvent(new w.CustomEvent("t2e-vault-change"));
  await ui.find(() => text(ui, "state") === "draft:2", "the reread review");
  host.setState("registered");
  w.dispatchEvent(new w.CustomEvent("t2e-vault-change"));
  await ui.find(() => text(ui, "state") === "registered:3", "the closed review");
  w.dispatchEvent(new w.CustomEvent("t2e-vault-change"));
  w.dispatchEvent(new w.CustomEvent("t2e-workspace-change"));
  await ui.click("Hide");
  assert.equal(count(host, "probe_review"), 3);
});

test("review card hook keeps a load failure apart from action failures and stops updating after unmount", async (t) => {
  const host = backend({ failLoad: true });
  const ui = mountDesktop(await fixture, host);
  t.after(ui.close);
  await ui.find(() => text(ui, "load-error") === "load failed", "the load error");
  assert.equal(text(ui, "action-error"), null);
  assert.equal(text(ui, "state"), "loading");
  const w = ui.doc.defaultView;
  w.dispatchEvent(new w.CustomEvent("t2e-vault-change"));
  await ui.click("Hide");
  assert.equal(count(host, "probe_review"), 1, "no signal reload before a record exists");

  const second = backend();
  const view = mountDesktop(await fixture, second);
  t.after(view.close);
  await view.find(() => text(view, "state") === "draft:1", "the loaded review");
  (await view.button("Decide")).click();
  await view.find(() => second.pending.length === 1, "the decision under way");
  const errors = [];
  const v = view.doc.defaultView;
  v.addEventListener("error", (event) => errors.push(event.message));
  await view.click("Hide");
  assert.ok(!view.doc.querySelector('[aria-label="probe"]'));
  second.pending[0].ok({ state: "done", reads: 5 });
  await view.find(() => v.afterDecideLive !== undefined, "the decision answered after unmount");
  assert.equal(v.afterDecideLive, false);
  assert.deepEqual(errors, []);
  assert.equal(count(second, "probe_review"), 1, "an unmounted card does not reread");
});
