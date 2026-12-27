import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { buildExtension } from "../../integrations/chrome-extension/build.mjs";
import { verifyBoundary, verifyKit } from "../../integrations/chrome-extension/verify-kit.mjs";

const kit = new URL("../../vendor/agent-kit/", import.meta.url);

test("AC-56 pins unchanged upstream files and rejects one altered byte", async (t) => {
  const output = await mkdtemp(join(tmpdir(), "kit-copy-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  await cp(kit, output, { recursive: true });
  const { commit } = await verifyKit(output);
  assert.equal(commit, "e7ef131b1cf8c7785fc85ec84a76e3e54f161d88");
  await writeFile(join(output, "packages/browser-core/src/protocol.mjs"), "\n", { flag: "a" });
  await assert.rejects(verifyKit(output), /hash mismatch.*protocol.mjs/i);
});

test("AC-56 rejects a product import independently of hash verification", () => {
  assert.doesNotThrow(() => verifyBoundary("export const PROTOCOL = 1"));
  assert.throws(
    () => verifyBoundary("import { org } from '../../../src/features/organizations'"),
    /dependency/i,
  );
});

test("AC-56 two hosts use the pinned protocol with different permitted organizations", async () => {
  const { packets, Chunks } = await import(
    "../../vendor/agent-kit/packages/browser-core/src/protocol.mjs"
  );
  for (const [allowed, denied] of [
    ["mint", "rose"],
    ["rose", "mint"],
  ]) {
    const processed = [];
    const receive = (raw) => {
      const message = new Chunks().accept(raw);
      if (message.org === allowed) processed.push(message.org);
    };
    for (const org of [denied, allowed]) packets({ org }).forEach(receive);
    assert.deepEqual(processed, [allowed]);
  }
});

test("F17-04 packaging builds from an allowlist and binds the extension ID to the desktop host", async (t) => {
  const output = await mkdtemp(join(tmpdir(), "t2e-package-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const built = await buildExtension(output);
  const manifest = JSON.parse(await readFile(join(built.directory, "manifest.json"), "utf8"));
  const keyHash = createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest("hex")
    .slice(0, 32);
  const id = [...keyHash].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
  assert.equal(id, built.identity.extensionId);
  assert.equal(manifest.name, "T2E Browser");
  assert.equal(manifest.default_locale, "en");
  for (const [locale, title] of [
    ["ko", "T2E 연결"],
    ["en", "Connect T2E"],
  ]) {
    const messages = JSON.parse(
      await readFile(join(built.directory, "_locales", locale, "messages.json"), "utf8"),
    );
    assert.equal(messages.title.message, title);
    const archived = execFileSync("unzip", [
      "-p",
      built.archive,
      `_locales/${locale}/messages.json`,
    ]);
    assert.deepEqual(JSON.parse(archived.toString()), messages);
  }
  assert.deepEqual([...manifest.permissions].sort(), [
    "activeTab",
    "alarms",
    "contextMenus",
    "debugger",
    "nativeMessaging",
    "storage",
    "tabGroups",
    "tabs",
  ]);
  assert.deepEqual(manifest.optional_permissions, ["scripting"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal((await readFile(built.archive)).subarray(0, 2).toString(), "PK");
  for (const f of [
    "LICENSE",
    "NOTICE",
    "agent-kit/LICENSE",
    "agent-kit/NOTICE",
    "agent-kit/manifest.json",
  ])
    assert.ok((await readFile(join(built.directory, f))).length);
});

test("F17-04 MV3 restart uses a matching ESM identity and no packaged JSON imports", async (t) => {
  const output = await mkdtemp(join(tmpdir(), "t2e-mv3-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { directory } = await buildExtension(output);
  const files = await readdir(directory, { recursive: true });
  for (const file of files.filter((name) => /\.m?js$/u.test(name))) {
    const code = await readFile(join(directory, file), "utf8");
    assert.doesNotMatch(code, /\b(?:with|assert)\s*\{\s*["']?type["']?\s*:\s*["']json["']/u, file);
    assert.doesNotMatch(code, /identity\.json/u, file);
  }
  assert.ok(!files.includes("identity.json"));
  assert.ok(files.includes("identity.mjs"));
  const expected = JSON.parse(
    await readFile("integrations/chrome-extension/identity.json", "utf8"),
  );
  const source = await import("../../integrations/chrome-extension/identity.mjs");
  const built = await import(pathToFileURL(join(directory, "identity.mjs")).href);
  assert.deepEqual(source.default, expected);
  assert.deepEqual(built.default, expected);
});

test("F07-06 a profile pairs only to its own host, pauses and revokes independently", async () => {
  const { createProfileClient } = await import("../../integrations/chrome-extension/client.mjs");
  const calls = [];
  const other = { state: "paired", tabs: 0 };
  let state = {};
  let enabled = false;
  let paused = false;
  const client = createProfileClient({
    read: async () => state,
    write: async (patch) => {
      state = { ...state, ...patch };
    },
    send: async (host, message) => {
      assert.equal(host, "app.t2e.browser");
      assert.equal(message.protocol, 1);
      if (message.action === "pair") {
        assert.equal(message.code, "sample-code");
        enabled = true;
        return { ok: true, token: "local-fixture" };
      }
      if (!enabled || message.token !== "local-fixture") return { ok: false, error: "Unpaired" };
      if (message.action === "pause") paused = true;
      if (message.action === "resume") paused = false;
      if (message.action === "revoke") enabled = false;
      if (message.action === "shareTab" && !paused) calls.push(message.origin);
      return { ok: true, status: paused ? "paused" : "paired" };
    },
  });
  await assert.rejects(client.shareTab("https://example.invalid/private?a=b"), /pair/i);
  await client.pair("sample-code");
  await client.shareTab("https://example.invalid/private?a=b");
  await client.pause();
  await assert.rejects(client.shareTab("https://example.invalid"), /pause/i);
  await client.resume();
  await client.revoke();
  await assert.rejects(client.shareTab("https://example.invalid"), /pair/i);
  assert.deepEqual(calls, ["https://example.invalid"]);
  assert.deepEqual(other, { state: "paired", tabs: 0 });
});

test("AC-58 isolated source snapshot produces identical extension ZIP bytes with pinned notices", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "t2e-clean-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const item of [
    "integrations/chrome-extension",
    "desktop-ui/src/features/browser/procedure-document.mjs",
    "addons/billing-console/artifact.json",
    "vendor/agent-kit",
    "LICENSE",
    "NOTICE",
  ]) {
    await cp(new URL(`../../${item}`, import.meta.url), join(root, item), { recursive: true });
  }
  const build = join(root, "integrations/chrome-extension/build.mjs");
  const archive = join(root, ".out/t2e-chrome-extension.zip");
  const first = execFileSync(process.execPath, [build], {
    cwd: root,
    env: { PATH: "/usr/bin:/bin", TZ: "Asia/Seoul" },
  })
    .toString()
    .trim();
  assert.equal(first, await realpath(archive));
  const bytes = await readFile(archive);
  execFileSync(process.execPath, [build], {
    cwd: root,
    env: { PATH: "/usr/bin:/bin", TZ: "America/Los_Angeles" },
  });
  assert.equal(
    createHash("sha256")
      .update(await readFile(archive))
      .digest("hex"),
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.deepEqual(
    execFileSync("/usr/bin/unzip", ["-p", archive, "procedure.mjs"]),
    await readFile(join(root, "desktop-ui/src/features/browser/procedure-document.mjs")),
  );
  const listing = execFileSync("/usr/bin/unzip", ["-Z1", archive], { encoding: "utf8" });
  assert.match(listing, /agent-kit\/manifest.json/);
  assert.doesNotMatch(listing, /(?:^|\/)\.git|plans\/|\.env|PRIVATE KEY/);
});

test("F07-08 diagnoses missing host, a mismatched origin, and a registered host without revealing profile secrets", async (t) => {
  const { diagnose } = await import("../../integrations/chrome-extension/diagnose.mjs");
  const dir = await mkdtemp(join(tmpdir(), "t2e-diagnose-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { identity, directory } = await buildExtension(dir);
  const host = join(dir, "host.json");
  const socket = join(dir, "missing.sock");
  const report = () => diagnose({ extension: directory, host, socket });
  assert.equal((await report()).nativeHost, "missing");
  await writeFile(
    host,
    JSON.stringify({
      name: identity.host,
      path: process.execPath,
      type: "stdio",
      allowed_origins: ["chrome-extension://other/"],
    }),
  );
  assert.equal((await report()).nativeHost, "wrong-identity");
  await writeFile(
    host,
    JSON.stringify({
      name: identity.host,
      path: process.execPath,
      type: "stdio",
      allowed_origins: [`chrome-extension://${identity.extensionId}/`],
    }),
  );
  const ok = await report();
  assert.equal(ok.extension, "matches");
  assert.equal(ok.nativeHost, "registered");
  assert.equal(ok.socket, "missing");
});

test("profile revoked in desktop can pair again without clearing the browser profile", async () => {
  const { createProfileClient } = await import("../../integrations/chrome-extension/client.mjs");
  let state = { token: "stale" };
  const client = createProfileClient({
    read: async () => state,
    write: async (patch) => {
      state = { ...state, ...patch };
    },
    send: async (_, msg) =>
      msg.action === "status"
        ? { ok: false, code: "revoked", error: "Profile disconnected" }
        : { ok: true, token: "new" },
  });
  assert.equal(await client.status(), "disconnected");
  assert.equal(state.token, null);
  await client.pair("fresh-code");
  assert.equal(state.token, "new");
});

test("F07-08 command exits with a diagnosis for a fresh isolated desktop profile", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const directory = await mkdtemp(join(tmpdir(), "t2e-browser-diag-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const built = await buildExtension(directory);
  const script = new URL("../../integrations/chrome-extension/diagnose.mjs", import.meta.url);
  const { fileURLToPath } = await import("node:url");
  const result = spawnSync(process.execPath, [fileURLToPath(script), built.directory], {
    env: { T2E_PROFILE_ROOT: directory },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout), {
    extension: "matches",
    nativeHost: "missing",
    socket: "missing",
  });
});

test("an active paired extension opens only the requested ordinary tab and acknowledges once", async () => {
  const { openRequestedTab } = await import("../../integrations/chrome-extension/open-tab.mjs");
  const tabs = [];
  const responses = [];
  const api = {
    storage: { local: { get: async () => ({ token: "sample", paused: false }) } },
    tabs: {
      create: async (args) => {
        tabs.push(args);
        return { id: 5 };
      },
    },
    runtime: {
      sendNativeMessage: async (host, data) => {
        assert.equal(host, "app.t2e.browser");
        responses.push(data);
        return { ok: true };
      },
    },
  };
  const request = { type: "openUrl", request: "a".repeat(32), url: "https://example.invalid/desk" };
  await openRequestedTab(api, "sample", request);
  await openRequestedTab(api, "sample", { ...request, url: "javascript:alert(1)" });
  await openRequestedTab(api, "revoked", request);
  assert.deepEqual(tabs, [{ url: "https://example.invalid/desk", active: true }]);
  assert.deepEqual(
    responses.map((v) => v.opened),
    [true, false, false],
  );
});

const settled = () => new Promise((resolve) => setImmediate(resolve));
const wakeNumber = "a1".repeat(16);
const wakeUrl = (number) =>
  `data:text/html,%3Ctitle%3ET2E%20Browser%3C%2Ftitle%3E#t2e-wake-${number}`;
function wakeBrowser(rows) {
  const removed = [];
  const api = {
    tabs: {
      query: async () => rows.map((row) => ({ ...row })),
      get: async (id) => {
        const row = rows.find((tab) => tab.id === id);
        if (!row) throw Error("No tab");
        return { ...row };
      },
      remove: async (id) => {
        removed.push(id);
        rows.splice(
          rows.findIndex((tab) => tab.id === id),
          1,
        );
      },
    },
  };
  return { api, removed };
}

test("F07-06 only the reported wake tab is closed and never as the last tab of its window", async () => {
  const { createWakeTabs } = await import("../../integrations/chrome-extension/wake-tabs.mjs");
  const other = "b2".repeat(16);
  const rows = [
    { id: 1, windowId: 1, url: "https://example.invalid/mine" },
    { id: 2, windowId: 1, url: wakeUrl(wakeNumber) },
    { id: 3, windowId: 1, url: wakeUrl("c3".repeat(16)) },
    { id: 4, windowId: 2, url: "", pendingUrl: wakeUrl(other) },
    { id: 5, windowId: 1, url: wakeUrl("d4".repeat(16)), pendingUrl: "https://example.invalid/" },
    { id: 6, windowId: 3, url: "chrome://newtab/" },
  ];
  const { api, removed } = wakeBrowser(rows);
  let clock = 1000;
  const wake = createWakeTabs(api, () => clock);
  await wake.expect([wakeNumber, other, "d4".repeat(16), "not-a-number"]);
  assert.deepEqual(removed, [2]);
  rows.push({ id: 7, windowId: 2, url: "https://example.invalid/task" });
  await wake.changed();
  assert.deepEqual(removed, [2, 4]);
  assert.deepEqual(
    rows.map((tab) => tab.id),
    [1, 3, 5, 6, 7],
  );
  await wake.expect(["e5".repeat(16)]);
  rows.push({ id: 8, windowId: 3, url: wakeUrl("e5".repeat(16)) });
  clock += 61_000;
  await wake.changed();
  assert.deepEqual(removed, [2, 4]);
});

test("F07-06 a wake tab reconnects a dropped extension at once and the host's number closes it", async (t) => {
  const listeners = {};
  const event = (name) => ({
    addListener(f) {
      listeners[name] = f;
    },
  });
  const ports = [];
  const rows = [
    { id: 1, windowId: 1, url: "https://example.invalid/mine" },
    { id: 2, windowId: 1, url: wakeUrl(wakeNumber) },
  ];
  const { api, removed } = wakeBrowser(rows);
  const quiet = { addListener() {} };
  globalThis.chrome = {
    contextMenus: { onClicked: quiet, create() {} },
    runtime: {
      connectNative() {
        const port = {
          sent: [],
          onMessage: {
            addListener(f) {
              port.receive = f;
            },
          },
          onDisconnect: {
            addListener(f) {
              port.drop = f;
            },
          },
          postMessage: (message) => port.sent.push(message),
          disconnect() {},
        };
        ports.push(port);
        return port;
      },
      onStartup: quiet,
      onInstalled: quiet,
    },
    alarms: { clear: async () => {}, onAlarm: quiet, create: async () => {} },
    storage: {
      local: { get: async () => ({ token: "sample", paused: false }), set: async () => {} },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: quiet,
    },
    tabs: {
      ...api.tabs,
      onRemoved: quiet,
      onCreated: event("created"),
      onUpdated: event("updated"),
      onAttached: event("attached"),
    },
    tabGroups: {},
    debugger: { onEvent: quiet, onDetach: quiet },
  };
  t.after(() => {
    Reflect.deleteProperty(globalThis, "chrome");
  });
  await import("../../integrations/chrome-extension/background.mjs?wake");
  await settled();
  assert.equal(ports.length, 1);
  ports[0].drop();
  listeners.created({ id: 9, windowId: 1, url: "https://example.invalid/other" });
  await settled();
  assert.equal(ports.length, 1);
  listeners.created({ id: 2, windowId: 1, url: "", pendingUrl: wakeUrl(wakeNumber) });
  await settled();
  assert.equal(ports.length, 2);
  assert.equal(ports[1].sent[0].action, "listenOpen");
  assert.deepEqual(removed, []);
  ports[1].receive({ ok: true, listening: true, control: 1, wake: [wakeNumber] });
  await settled();
  assert.deepEqual(removed, [2]);
});

test("desktop revocation lets go of every tab, closes the extension channel and suppresses reconnect alarms", async (t) => {
  const target = { token: "old", paused: false };
  let onMessage;
  let onDisconnect;
  let disconnected = 0;
  const alarms = [];
  const sent = [];
  const held = new Set();
  const tab = { id: 7, url: "https://example.invalid/", title: "Example", windowId: 1 };
  const event = { addListener() {} };
  const port = {
    onMessage: {
      addListener(f) {
        onMessage = f;
      },
    },
    onDisconnect: {
      addListener(f) {
        onDisconnect = f;
      },
    },
    postMessage(message) {
      sent.push(message);
    },
    disconnect() {
      disconnected++;
      onDisconnect?.();
    },
  };
  globalThis.chrome = {
    contextMenus: { onClicked: event, create() {} },
    runtime: { connectNative: () => port, onStartup: event, onInstalled: event },
    alarms: { clear: async () => {}, onAlarm: event, create: async (...args) => alarms.push(args) },
    storage: {
      local: { get: async () => ({ ...target }), set: async (v) => Object.assign(target, v) },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: event,
    },
    tabs: {
      onRemoved: event,
      onCreated: event,
      onUpdated: event,
      onAttached: event,
      get: async () => tab,
      query: async () => [tab],
    },
    tabGroups: {},
    debugger: {
      onEvent: event,
      onDetach: event,
      getTargets: async () => [{ id: "page", tabId: tab.id }],
      attach: async ({ tabId }) => held.add(tabId),
      detach: async ({ tabId }) => held.delete(tabId),
      sendCommand: async () => ({}),
    },
  };
  t.after(() => {
    Reflect.deleteProperty(globalThis, "chrome");
  });
  const now = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["Date"], now });
  await import("../../integrations/chrome-extension/background.mjs?revocation");
  await settled();
  assert.equal(sent[0].control, 1);
  const command = { method: "AgentKit.attach", params: { targetId: "page" } };
  const request = { type: "request", kind: "command", sid: "talk", deadlineMs: now + 9000 };
  onMessage({ ...request, id: "one", command });
  await settled();
  assert.deepEqual(sent.at(-1), { type: "result", id: "one", value: {} });
  assert.deepEqual([...held], [tab.id]);
  onMessage({ ok: false, code: "revoked" });
  await settled();
  assert.equal(target.token, null);
  assert.equal(disconnected, 1);
  await settled();
  assert.equal(held.size, 0);
  const answered = sent.length;
  onMessage({ ...request, id: "late", command });
  await settled();
  assert.equal(sent.length, answered);
  assert.equal(held.size, 0);
  assert.deepEqual(alarms, []);
});
