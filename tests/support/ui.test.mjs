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
