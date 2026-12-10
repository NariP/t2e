import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("installed Mac controls and conversation inspect a synthetic native window, cancel and confirm only its reviewed button", async (t) => {
  const host = await makeWorkspaceHost(t);
  const data = async (n) => JSON.parse(await readFile(`addons/native-controls/${n}`, "utf8"));
  await host.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:fixture-native",
      context: null,
      bundle: {
        manifest: await data("artifact.json"),
        files: { "panels/native.json": await data("panels/native.json") },
      },
    },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Window guide" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Mac app controls");
  await view.click("Find supported Mac apps");
  await view.click("Inspect window");
  await view.click("Review press · Clear");
  await view.click("Cancel");
  const writes = () =>
    host.calls.filter((c) => c.command === "native_control" && c.args.action.op === "press");
  assert.equal(writes().length, 0);
  await view.click("Workspace");
  await view.click("Window guide");
  await view.field("Message", "inspect Calculator window");
  await view.click("Send");
  await view.find(
    () => view.doc.body.textContent.includes("Calculator · Synthetic calculator"),
    "inspected window in conversation",
  );
  await view.click("Clear");
  await view.click("Confirm press");
  await view.find(() => view.doc.body.textContent.includes("Control pressed"), "receipt");
  assert.equal(writes().length, 1);
});
