import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as playwright from "playwright-core";
import { ValueError, limits } from "../../integrations/browser-engine/src/runtime.mjs";
import { Service } from "../../integrations/browser-engine/src/worker.mjs";
import { waitFor } from "../desktop/dom-fixture.mjs";
import { waitScale } from "../desktop/wait-scale.mjs";
import { trustLocalPort } from "../fixtures/network-guard.mjs";

function browserExecutable() {
  if (process.env.T2E_BROWSER_EXECUTABLE) return process.env.T2E_BROWSER_EXECUTABLE;
  const pinned = playwright.chromium.executablePath();
  return existsSync(pinned) ? pinned : null;
}
export const CHROME = browserExecutable();
export const skip = CHROME
  ? false
  : "Chrome for Testing is not installed: run pnpm exec playwright-core install chromium";
export const isValueError = (error) => error instanceof ValueError;

export function tracked(promise) {
  const state = { done: false, promise };
  const finish = () => {
    state.done = true;
  };
  promise.then(finish, finish);
  return state;
}

limits.PUBLISH_SCROLL_MS = 30000 * waitScale;
limits.PUBLISH_CLICK_MS = 30000 * waitScale;

export async function patchLimit(name, value, fn) {
  const original = limits[name];
  limits[name] = value;
  try {
    return await fn();
  } finally {
    limits[name] = original;
  }
}

export const HTML = `<html><body><input aria-label="Name"><button onclick="document.querySelector('#result').innerText=document.querySelector('input').value;window.count=(window.count||0)+1">Apply</button><p id="result"></p><input type="file"></body></html>`;

export function debugEndpoint(dir) {
  const file = join(dir, "DevToolsActivePort");
  return waitFor(() => {
    if (!existsSync(file)) return null;
    const [port, path] = readFileSync(file, "utf8").trim().split(/\r?\n/);
    return Number(port) > 0 && path?.startsWith("/devtools/browser/") ? [port, path] : null;
  }, "Chrome for Testing to write a debugging endpoint");
}

const OFFLINE_BROWSER_ARGS = [
  "--disable-background-networking",
  "--disable-component-update",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
];

const loopback = (url) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);

export const painted = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );

async function openFixture() {
  const dir = mkdtempSync(join(tmpdir(), "browser-engine-test-"));
  const context = await playwright.chromium.launchPersistentContext(dir, {
    executablePath: CHROME,
    headless: true,
    args: ["--remote-debugging-port=0", ...OFFLINE_BROWSER_ARGS],
  });
  await context.route(
    (url) => /^(?:https?|wss?):$/u.test(url.protocol) && !loopback(url),
    (route) => route.abort("internetdisconnected"),
  );
  const [port, path] = await debugEndpoint(dir).catch(async (error) => {
    try {
      await context.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    throw error;
  });
  trustLocalPort(port);
  const f = {
    dir,
    context,
    playwright,
    endpoint: `ws://127.0.0.1:${port}${path}`,
    service: new Service(playwright),
    page: context.pages()[0],
  };
  await f.page.route("http://fixture.test/**", (route) =>
    route.fulfill({ body: HTML, contentType: "text/html" }),
  );
  await f.page.goto("http://fixture.test/");
  await painted(f.page);
  const browser = await f.service.connection(f.endpoint);
  const [tabs] = await f.service.targets(browser);
  const tab = tabs.find((t) => t.url === "http://fixture.test/");
  f.req = {
    endpoint: f.endpoint,
    browserContextId: tab.browserContextId,
    sid: "one",
    readonly: false,
  };
  f.target = tab.targetId;
  f.snapshot = (sid = "one", target = null) =>
    f.service.handle({
      ...f.req,
      sid,
      args: { action: "snapshot", detail: "full", tabId: target || f.target },
    });
  f.execute = (snap, steps) =>
    f.service.handle({ ...f.req, args: { action: "execute", revision: snap.revision, steps } });
  f.close = async () => {
    await f.service.close().catch(() => {});
    await context.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  return f;
}

export function browserTest(name, fn, options = {}) {
  return test(name, { timeout: 120000 * waitScale, skip, ...options }, async (t) => {
    const f = await openFixture();
    t.after(() => f.close());
    await fn(f, t);
  });
}
