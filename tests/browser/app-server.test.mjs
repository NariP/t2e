import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { installHostDouble, launchServer } from "./app-server.mjs";

test("the desktop fixture enforces command and operation boundaries, including calls caught by the UI", async () => {
  const dom = new JSDOM("", { url: "http://127.0.0.1:1212", runScripts: "outside-only" });
  try {
    const errors = [];
    dom.window.recordUnexpected = async (name) => errors.push(name);
    dom.window.eval(`(${installHostDouble.toString()})()`);
    const host = dom.window.__TAURI_INTERNALS__;
    assert.equal(typeof host.transformCallback, "function");
    const frame = dom.window.document.createElement("iframe");
    dom.window.document.body.append(frame);
    frame.contentWindow.eval(`(${installHostDouble.toString()})()`);
    assert.equal(frame.contentWindow.__TAURI_INTERNALS__, undefined);
    const id = host.transformCallback(() => {});
    const listener = await host.invoke("plugin:event|listen", {
      event: "t2e:pet-open",
      handler: id,
    });
    await host.invoke("plugin:event|unlisten", { event: "t2e:pet-open", eventId: listener });
    assert.deepEqual(
      Array.from(await host.invoke("workspace_query", { request: { kind: "projects" } })),
      [],
    );
    const agenda = await host.invoke("inbox_action", {
      request: { kind: "calendarAgenda", organizations: ["personal"] },
    });
    assert.equal(agenda.events.length, 0);
    await assert.rejects(
      host.invoke("artifact_library", { request: { op: "unexpected" } }),
      /Unexpected/,
    );
    await assert.rejects(host.invoke("unknown_command", { token: "secret-test" }), /Unexpected/);
    await assert.rejects(
      host.invoke("workspace_query", { request: { kind: "bad / synthetic secret" } }),
      /Unexpected/,
    );
    assert.deepEqual(errors, [
      "artifact_library.unexpected",
      "unknown_command",
      "invalid-operation",
    ]);
  } finally {
    dom.window.close();
  }
});
test("the exploration listener records same-origin violations and rejects cross-origin reports", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-browser-listener-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "index.html"), "<html><head></head><body></body></html>");
  const site = await launchServer(dir, { injectHost: true });
  t.after(() => new Promise((done) => site.server.close(done)));
  const root = await fetch(site.origin);
  assert.ok(root.headers.get("content-security-policy").includes("form-action 'none'"));
  const script = await (await fetch(`${site.origin}/fixture-host.js`)).text();
  const dom = new JSDOM("", { url: site.origin, runScripts: "outside-only" });
  t.after(() => dom.window.close());
  let report;
  let delivery;
  dom.window.fetch = (path, options) => {
    report = path;
    delivery = fetch(new URL(path, site.origin), {
      ...options,
      headers: { ...options.headers, origin: site.origin },
    });
    return delivery;
  };
  dom.window.eval(script);
  await assert.rejects(dom.window.__TAURI_INTERNALS__.invoke("unexpected_send"), /Unexpected/);
  assert.deepEqual(site.violations, ["unexpected_send"]);
  const blocked = new dom.window.Event("securitypolicyviolation");
  Object.defineProperty(blocked, "effectiveDirective", { value: "connect-src" });
  dom.window.document.dispatchEvent(blocked);
  await delivery;
  assert.equal(dom.window.document.documentElement.dataset.fixtureViolation, "CSP.connect-src");
  const cross = await fetch(new URL(report, site.origin), {
    method: "POST",
    headers: { origin: "https://foreign.invalid", "content-type": "text/plain" },
    body: "bad",
  });
  assert.equal(cross.status, 403);
  assert.deepEqual(site.violations, ["unexpected_send", "CSP.connect-src"]);
});

test("the compiled desktop shell navigates all default routes against the exploration host", async (t) => {
  const profile = new JSDOM("", { url: "http://127.0.0.1:1212", runScripts: "outside-only" });
  t.after(() => profile.window.close());
  const violations = [];
  profile.window.recordUnexpected = async (label) => violations.push(label);
  profile.window.eval(`(${installHostDouble.toString()})()`);
  const bridge = profile.window.__TAURI_INTERNALS__;
  const ui = mountDesktop(await buildDesktop(), bridge, { events: true });
  t.after(ui.close);
  await ui.click("Codex");
  await ui.click("English");
  await ui.click("Maybe later");
  for (const [name, expected] of [
    ["Organizations", "New organization"],
    ["Library", "Create definition"],
    ["Storage", "Save schedule"],
    ["Inbox", "Manage sources"],
    ["Browser", "Connect a Chrome profile"],
    ["Execution queue", "Stall"],
    ["Usage", "Show stored usage"],
    ["Remote devices", "remote"],
    ["Settings", "Measure UI stalls"],
    ["Workspace", "Create bot"],
  ]) {
    await ui.click(name);
    if (name === "Organizations") await ui.field("Working organization", "personal");
    await ui.find(
      () =>
        ui.doc.querySelector("main")?.textContent.toLowerCase().includes(expected.toLowerCase()),
      expected,
    );
  }
  await ui.find(
    () => profile.window.__T2E_TEST_CALLS__.some((r) => r.args?.request?.kind === "calendarAgenda"),
    "saved calendar query",
  );
  assert.deepEqual(violations, []);
});
