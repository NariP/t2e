import assert from "node:assert/strict";
import test from "node:test";
import { createSimulator } from "../../integrations/simulator/control.mjs";

test("explicit connect, frame, tap, agent handoff, revocation and independent scope", async () => {
  const events = [];
  const driver = {
    async list() {
      return [{ id: "test-ios", name: "Test phone" }];
    },
    async connect(id) {
      events.push(id);
      return {
        capabilities: { touch: true },
        geometry: { width: 4, height: 3, revision: 1 },
        async frame() {
          return { frameId: 1, bytes: Buffer.from("fixture"), mime: "image/png" };
        },
        async act(input, guard) {
          guard();
          events.push(input.action);
          return {};
        },
        async cancel() {},
        async close() {
          events.push("closed");
        },
      };
    },
  };
  const host = createSimulator({
    ios: driver,
    android: {
      async list() {
        return [];
      },
    },
  });
  try {
    assert.deepEqual(events, []);
    const [device] = await host.human({ action: "list" });
    assert.equal(device.name, "Test phone");
    const s = await host.human({
      action: "connect",
      scope: "personal",
      platform: "ios",
      deviceId: device.id,
    });
    const req = { scope: "personal", id: s.id };
    const frame = await host.human({ ...req, action: "frame" });
    assert.equal(frame.src, "data:image/png;base64,Zml4dHVyZQ==");
    const act = { ...req, action: "tap", x: 0.25, y: 0.5, epoch: s.epoch, requestId: "one" };
    assert.equal((await host.human({ ...act, callId: "first" })).delivery, "completed");
    await host.human({ ...act, callId: "retry" });
    assert.deepEqual(events, ["test-ios", "tap"]);
    await assert.rejects(host.human({ ...req, scope: "another", action: "frame" }));
    const handoff = await host.human({ ...req, action: "handoff", epoch: s.epoch });
    await assert.rejects(host.human({ ...act, requestId: "two", epoch: handoff.epoch }));
    await assert.rejects(host.agent("bad", { action: "frame" }));
    await host.agent(handoff.key, { action: "frame" });
    assert.equal(
      (await host.agent(handoff.key, { action: "tap", requestId: "agent-1", x: 0.1, y: 0.1 }))
        .delivery,
      "completed",
    );
    await host.human({ ...req, action: "takeBack", epoch: handoff.epoch });
    await assert.rejects(host.agent(handoff.key, { action: "frame" }));
    await host.human({ ...req, action: "disconnect" });
    assert.equal(events.at(-1), "closed");
  } finally {
    await host.close();
  }
});

test("Android selects only emulators, tap uses the observed size and no physical device receives input", async () => {
  const { androidDriver } = await import("../../integrations/simulator/android.mjs");
  const calls = [];
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(400, 16);
  bytes.writeUInt32BE(300, 20);
  const android = androidDriver("test-adb", async (args) => {
    calls.push(args);
    if (args[0] === "devices")
      return Buffer.from(
        "List of devices attached\nreal-phone device model:Personal\nemulator-5554 device model:Test_AVD\n",
      );
    if (args.includes("screencap")) return bytes;
    return Buffer.alloc(0);
  });
  assert.deepEqual(await android.list(), [
    { id: "emulator-5554", name: "Test_AVD", state: "Booted" },
  ]);
  await assert.rejects(android.connect("real-phone"));
  const emulator = await android.connect("emulator-5554");
  await emulator.frame();
  await emulator.act({ action: "tap", x: 1, y: 1 }, () => {});
  assert.deepEqual(calls.at(-1), ["-s", "emulator-5554", "shell", "input", "tap", "399", "299"]);
  await assert.rejects(emulator.act({ action: "text", text: "bad&text" }, () => {}));
  assert.equal(calls.filter((c) => c.includes("real-phone")).length, 0);
});
