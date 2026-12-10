import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createSimulator } from "../../integrations/simulator/control.mjs";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
test("fresh bundled Simulator entry opens, asks before device enumeration and transfers manual control", async (t) => {
  const manifest = JSON.parse(await readFile("addons/simulator/artifact.json", "utf8"));
  const panel = JSON.parse(await readFile("addons/simulator/panels/devices.json", "utf8"));
  const item = {
    id: "fixture-sim",
    revision: 1,
    origin: "local:bundled/simulator",
    bundle: { manifest, files: { "panels/devices.json": panel } },
  };
  const device = { id: "generated", name: "Synthetic phone", state: "Booted" };
  const host = createSimulator({
    ios: {
      async list() {
        return [device];
      },
      async connect() {
        return {
          geometry: { width: 4, height: 4, revision: 1 },
          capabilities: { touch: true },
          async frame() {
            return { bytes: Buffer.from("frame"), mime: "image/png", frameId: 1 };
          },
          async act() {
            return {};
          },
          async cancel() {},
          async close() {},
        };
      },
    },
    android: {
      async list() {
        return [];
      },
    },
  });
  const calls = [];
  const desktop = mountDesktop(await buildDesktop(), {
    async invoke(command, args) {
      if (command === "artifact_library") return [item];
      if (command === "read_profile_section") return null;
      if (command === "release_status") return null;
      if (command === "simulator_control") {
        calls.push(args.request.action);
        return host.human(args.request);
      }
      if (command === "workspace_query") return [];
      return null;
    },
  });
  t.after(async () => {
    desktop.close();
    await host.close();
  });
  await desktop.click("Simulator");
  assert.deepEqual(calls, []);
  const org = await desktop.find(() => desktop.doc.querySelector("#sim-org"), "Organization");
  await desktop.field("Working organization", org.options[1].value);
  await desktop.click("Find devices");
  await desktop.click("Connect device");
  await desktop.find(() => desktop.doc.querySelector('img[alt="Simulator display"]'), "frame");
  await desktop.click("Hand control to agent");
  await desktop.button("Take back control");
  await desktop.click("Take back control");
  await desktop.button("Hand control to agent");
  await desktop.click("Disconnect");
  assert.deepEqual(
    calls.filter((v) => v === "connect"),
    ["connect"],
  );
});
