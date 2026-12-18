import assert from "node:assert/strict";
import test from "node:test";
import { fakeCommands, renderComponent, waitFor } from "./ui.mjs";

test("a component receives fixture commands and exposes rendered output", async (t) => {
  const invoke = fakeCommands({ read_status: ({ id }) => ({ name: `Ready ${id}` }) });
  const view = await renderComponent(t, {
    invoke,
    component: "<Status />",
    setup: `
      import { useEffect, useState } from "react";
      function Status() {
        const [name, setName] = useState("");
        useEffect(() => {
          window.__TAURI_INTERNALS__.invoke("read_status", { id: 7 })
            .then((response) => setName(response.name));
        }, []);
        return <output>{name}</output>;
      }
    `,
  });
  await waitFor(() => view.doc.querySelector("output")?.textContent === "Ready 7", "status");
  await assert.rejects(invoke("unsupported"), /unsupported/u);
});

test("the UI clock moves the window's dates with it and leaves timers without a delay to run", async () => {
  const { uiClock } = await import("./ui-clock.mjs");
  const real = [];
  const window = {
    Date,
    setTimeout: (fn, delay) => real.push([fn, delay]),
    clearTimeout() {},
    addEventListener() {},
  };
  const clock = uiClock({ dates: true });
  clock.attach(window);
  const start = window.Date.now();
  let fired = false;
  window.setTimeout(() => {
    fired = true;
  }, 4000);
  window.setTimeout(() => {});
  assert.deepEqual(
    real.map(([, delay]) => delay),
    [undefined],
  );
  await clock.advance(3999);
  assert.equal(fired, false);
  await clock.advance(1);
  assert.equal(fired, true);
  assert.ok(window.Date.now() - start >= 4000);
  assert.ok(new window.Date().getTime() - start >= 4000);
  assert.equal(new window.Date(0).getTime(), 0);
});
