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

test("the UI clock moves the window's dates with it and leaves timers without a delay to run, however long the test itself takes", async () => {
  const { uiClock } = await import("./ui-clock.mjs");
  const real = [];
  const started = 1_700_000_000_000;
  let outside = started;
  class Frozen extends Date {
    constructor(...args) {
      super(...(args.length ? args : [outside]));
    }
    static now() {
      return outside;
    }
  }
  const window = {
    Date: Frozen,
    setTimeout: (fn, delay) => real.push([fn, delay]),
    clearTimeout() {},
    addEventListener() {},
  };
  const clock = uiClock({ dates: true });
  clock.attach(window);
  const { Date: Moved, setTimeout: schedule } = window;
  outside += 5000;
  let fired = false;
  schedule(() => {
    fired = true;
  }, 4000);
  schedule(() => {});
  assert.deepEqual(
    real.map(([, delay]) => delay),
    [undefined],
  );
  await clock.advance(3999);
  assert.equal(fired, false);
  assert.equal(Moved.now(), started + 3999);
  await clock.advance(1);
  assert.equal(fired, true);
  assert.equal(Moved.now(), started + 4000);
  assert.equal(new Moved().getTime(), started + 4000);
  assert.equal(new Moved(0).getTime(), 0);
});
