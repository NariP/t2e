import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as playwright from "playwright-core";
import { Service } from "../../integrations/browser-engine/src/worker.mjs";
import { trustLocalPort } from "../fixtures/network-guard.mjs";

function browserExecutable() {
  if (process.env.T2E_BROWSER_EXECUTABLE) return process.env.T2E_BROWSER_EXECUTABLE;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return null;
  const app = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
  return (
    readdirSync(cache)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse()
      .flatMap((name) =>
        ["chrome-mac-arm64", "chrome-mac-x64"].map((folder) => join(cache, name, folder, app)),
      )
      .find((path) => existsSync(path)) ?? null
  );
}
export const CHROME = browserExecutable();
export const skip = CHROME ? false : "Chrome for Testing is not installed";
export const HTML = `<html><body><input aria-label="Name"><button onclick="document.querySelector('#result').innerText=document.querySelector('input').value;window.count=(window.count||0)+1">Apply</button><p id="result"></p><input type="file"></body></html>`;

export async function debugEndpoint(dir) {
  const file = join(dir, "DevToolsActivePort");
  const deadline = Date.now() + 5000;
  do {
    if (existsSync(file)) {
      const [port, path] = readFileSync(file, "utf8").trim().split(/\r?\n/);
      if (Number(port) > 0 && path?.startsWith("/devtools/browser/")) return [port, path];
    }
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error("Chrome for Testing did not write a debugging endpoint within five seconds");
}

export const OFFLINE_BROWSER_ARGS = [
  "--disable-background-networking",
  "--disable-component-update",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
];

const loopback = (url) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);

export async function openFixture() {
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
  return test(name, { timeout: 120000, skip, ...options }, async (t) => {
    const f = await openFixture();
    try {
      await fn(f, t);
    } finally {
      await f.close();
    }
  });
}
