import assert from "node:assert/strict";
import { test } from "node:test";
import { Cancelled, ValueError, sleep } from "../../integrations/browser-engine/src/runtime.mjs";
import { Service, limits } from "../../integrations/browser-engine/src/worker.mjs";

const ENDPOINT = "ws://127.0.0.1:9222/devtools/browser/test";

function connector(impl) {
  const fn = async (...args) => {
    fn.awaitCount++;
    return fn.impl(...args);
  };
  fn.awaitCount = 0;
  fn.impl = impl;
  return fn;
}
const tracked = (promise) => {
  const state = { done: false, promise };
  promise.then(
    () => {
      state.done = true;
    },
    () => {
      state.done = true;
    },
  );
  return state;
};
const patchLimit = async (name, value, fn) => {
  const original = limits[name];
  limits[name] = value;
  try {
    return await fn();
  } finally {
    limits[name] = original;
  }
};

test("timeout cancel and two sessions reuse one pending approval", async () => {
  let approve;
  const approved = new Promise((resolve) => {
    approve = resolve;
  });
  const browser = { isConnected: () => true };
  const connect = connector(async () => {
    await approved;
    return browser;
  });
  const service = new Service({ chromium: { connectOverCDP: connect } });
  await patchLimit("CONNECT_WAIT_SECONDS", 0.03, async () => {
    const outcomes = await Promise.allSettled([
      service.connection(ENDPOINT),
      service.connection(ENDPOINT),
    ]);
    assert.ok(
      outcomes.every(
        (r) =>
          r.status === "rejected" &&
          r.reason instanceof ValueError &&
          r.reason.message.includes("Keep the existing connection request"),
      ),
    );
    const pending = tracked(service.connectTasks.get(ENDPOINT));
    await sleep(0);
    assert.equal(pending.done, false);
    const caller = service.connection(ENDPOINT);
    caller.catch(() => {});
    await sleep(0.005);
    assert.equal(pending.done, false);
    assert.deepEqual(await service.handle({ control: "ping" }), { responsive: true });
    approve();
    assert.equal(await service.connection(ENDPOINT), browser);
    assert.equal(await service.connection(ENDPOINT), browser);
    assert.equal(connect.awaitCount, 1);
  });
  await service.close();
});

test("real disconnect reconnects only once for concurrent callers", async () => {
  const first = { isConnected: () => false };
  const second = { isConnected: () => true };
  const connect = connector(async () => second);
  const service = new Service({ chromium: { connectOverCDP: connect } });
  service.connections.set(ENDPOINT, first);
  const [a, b] = await Promise.all([service.connection(ENDPOINT), service.connection(ENDPOINT)]);
  assert.equal(a, second);
  assert.equal(b, second);
  assert.equal(connect.awaitCount, 1);
  await service.close();
});

test("failed connection can recover and shutdown cancels wait", async () => {
  const connect = connector(async () => {
    throw new Error("private browser data");
  });
  const service = new Service({ chromium: { connectOverCDP: connect } });
  await assert.rejects(
    service.connection(ENDPOINT),
    (error) => error instanceof ValueError && /Chrome disconnected/.test(error.message),
  );
  const browser = { isConnected: () => true };
  connect.impl = async () => browser;
  assert.equal(await service.connection(ENDPOINT), browser);
  await service.close();
  connect.impl = () => new Promise(() => {});
  service.connections.clear();
  await patchLimit("CONNECT_WAIT_SECONDS", 0.01, async () => {
    await assert.rejects(service.connection(ENDPOINT), ValueError);
  });
  const pending = service.connectTasks.get(ENDPOINT);
  await service.close();
  await assert.rejects(pending, Cancelled);
});

test("settings only profile can register but not be automated", async () => {
  const targets = [
    {
      type: "page",
      targetId: "personal-settings",
      url: "chrome://inspect/#remote-debugging",
      title: "Inspect",
      browserContextId: "personal",
    },
    {
      type: "page",
      targetId: "work",
      url: "https://example.com",
      title: "Work",
      browserContextId: "work",
    },
    { type: "page", targetId: "default-settings", url: "chrome://settings", title: "Settings" },
    {
      type: "service_worker",
      targetId: "worker",
      url: "chrome://worker",
      browserContextId: "worker",
    },
    {
      type: "page",
      targetId: "extension",
      url: "chrome-extension://abc/options.html",
      browserContextId: "personal",
    },
  ];
  const cdp = {
    send: async (method) =>
      method === "Target.getTargets"
        ? { targetInfos: targets }
        : { browserContextIds: ["work", "personal"] },
    detach: async () => {},
  };
  const browser = { newBrowserCDPSession: async () => cdp };
  const service = new Service(null);
  service.connection = async () => browser;
  const base = { endpoint: ENDPOINT, sid: "test", browserContextId: "personal" };
  const discovered = await service.handle({ ...base, control: "discover" });
  assert.deepEqual(
    new Set(discovered.tabs.map((t) => t.targetId)),
    new Set(["personal-settings", "work", "default-settings"]),
  );
  const bound = await service.handle({ ...base, control: "bind", target: "personal-settings" });
  assert.ok(bound.contexts.includes("personal"));
  const status = await service.handle({ ...base, control: "status" });
  assert.ok(status.contexts.includes("default"));
  assert.ok(status.profileWindows.includes("personal"));
  assert.deepEqual(
    status.tabs.map((t) => t.targetId),
    ["work"],
  );
  const ordinary = await service.handle({ ...base, args: { action: "tabs" } });
  assert.deepEqual(ordinary.tabs, []);
  await assert.rejects(
    service.handle({ ...base, control: "bind", target: "extension" }),
    ValueError,
  );
});
