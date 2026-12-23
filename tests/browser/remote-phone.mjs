import assert from "node:assert/strict";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { SourceTextModule } from "node:vm";
import { CookieJar, JSDOM } from "jsdom";

const [port, otherThread] = process.argv.slice(2);
assert.match(port, /^\d+$/);
const input = createInterface({ input: process.stdin });
const pending = new Map();
let nextId = 0;
input.on("line", (line) => {
  const { id, value } = JSON.parse(line);
  pending.get(id)(value);
  pending.delete(id);
});
function native(command, args = {}) {
  const id = ++nextId;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    process.stdout.write(`${JSON.stringify({ id, command, ...args })}\n`);
  });
}
const timer = setTimeout(() => {
  throw Error("Timed out driving the isolated phone");
}, 45000);
const issued = [];
const remote = (action) => native("remote_control", { action });
let phone;
try {
  const address = (await remote({ kind: "enable" })).url;
  assert.equal(address, "https://phone.example.ts.net:8443");
  const issue = async () => {
    const before = Math.floor(Date.now() / 1000);
    const value = await remote({ kind: "issue", organization: "work", writable: false });
    const after = Math.floor(Date.now() / 1000);
    assert.ok(value.expires >= before + 300 && value.expires <= after + 300);
    issued.push(value.code);
    return value.code;
  };
  const unexpected = [];
  const jar = new CookieJar();
  const replies = [];
  function denyTransport() {
    unexpected.push("phone transport");
    throw new Error("Unexpected phone transport");
  }
  const send = async (path, options = {}) => {
    const url = new URL(path, address);
    if (url.origin !== address) denyTransport();
    const cookie = await jar.getCookieString(url.href);
    const response = await new Promise((done, fail) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: Number(port),
          path: url.pathname,
          method: options.method ?? "GET",
          headers: {
            ...options.headers,
            host: url.host,
            origin: address,
            ...(cookie && { cookie }),
          },
        },
        async (res) => {
          try {
            const body = [];
            for await (const chunk of res) body.push(chunk);
            for (const entry of res.headers["set-cookie"] ?? [])
              await jar.setCookie(entry, url.href);
            done(
              new Response(Buffer.concat(body), { status: res.statusCode, headers: res.headers }),
            );
          } catch (err) {
            fail(err);
          }
        },
      );
      req.on("error", fail);
      req.end(options.body);
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    replies.push({ path: url.pathname, status: response.status });
    return response;
  };
  phone = new JSDOM(await (await send("/")).text(), {
    url: address,
    runScripts: "outside-only",
    cookieJar: jar,
  });
  const w = phone.window;
  Object.assign(w, {
    fetch: send,
    XMLHttpRequest: denyTransport,
    WebSocket: denyTransport,
    EventSource: denyTransport,
  });
  w.navigator.sendBeacon = denyTransport;
  const context = phone.getInternalVMContext();
  const source = async (url) =>
    new SourceTextModule(await (await send(url)).text(), {
      context,
      identifier: new URL(url, address).href,
    });
  const entry = await source("/mobile.mjs");
  await entry.link((specifier, module) => source(new URL(specifier, module.identifier).href));
  await entry.evaluate();
  const el = (id) => w.document.getElementById(id);
  const wait = (check, name) =>
    new Promise((resolve, reject) => {
      const shown = () => {
        if (!check()) return;
        observer.disconnect();
        clearTimeout(late);
        resolve();
      };
      const observer = new w.MutationObserver(shown);
      const late = setTimeout(() => {
        observer.disconnect();
        reject(Error(`Phone did not show ${name}. Status: ${el("status").textContent}`));
      }, 2000);
      observer.observe(w.document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      shown();
    });
  await wait(() => el("status").textContent === "Pair this phone", "initial pairing");
  const pair = (code) => {
    const form = el("pair");
    form.elements.code.value = code;
    form.elements.name.value = "Synthetic phone";
    form.requestSubmit();
  };
  const expired = await issue();
  await native("expire_code");
  pair(expired);
  await wait(
    () => el("status").textContent === "Invalid or expired pairing code",
    "expired code rejection",
  );
  const code = await issue();
  pair(code);
  await wait(() => el("threads").querySelector("button"), "scoped thread list");
  assert.equal(el("pair").hidden, true);
  const cookie = await jar.getCookies(`${address}/api/command`);
  assert.equal(cookie.length, 1);
  assert.ok(cookie[0].httpOnly && cookie[0].secure && cookie[0].sameSite === "strict");
  assert.equal(w.document.cookie, "");
  const post = (path, body) =>
    send(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await post("/api/pair", { code, name: "Second phone" })).status, 401);
  assert.equal((await post("/api/command", { kind: "read", id: otherThread })).status, 403);
  const listing = await (await post("/api/command", { kind: "threads" })).json();
  assert.deepEqual(
    listing.threads.map((thread) => thread.title),
    ["Atelier forecast"],
  );
  assert.equal(
    (
      await post("/api/command", {
        kind: "draft",
        id: listing.threads[0].id,
        text: "Synthetic edit",
      })
    ).status,
    403,
  );
  assert.match(el("threads").textContent, /Atelier forecast/);
  assert.doesNotMatch(w.document.body.textContent, /Family expenses|Personal organization body/);
  el("threads").querySelector("button").click();
  await wait(
    () => el("messages").textContent.includes("Selected organization body"),
    "scoped conversation",
  );
  assert.equal(el("draft").hidden, true);
  assert.equal(el("title").textContent, "Atelier forecast");
  const paired = (await remote({ kind: "status" })).devices;
  assert.deepEqual(
    paired.map((device) => [device.name, device.organization, device.writable]),
    [["Synthetic phone", "work", false]],
  );
  const after = await remote({ kind: "revoke", id: paired[0].id });
  assert.deepEqual(after.devices, []);
  el("refresh").click();
  await wait(() => el("status").textContent === "Device disconnected", "revoked response");
  assert.deepEqual(replies.at(-1), { path: "/api/command", status: 401 });
  assert.equal(el("pair").hidden, false);
  assert.ok(el("conversation").hidden && el("workspace").hidden);
  assert.equal(el("draft").elements.draft.value, "");
  assert.doesNotMatch(
    w.document.body.textContent,
    /Atelier forecast|Selected organization body|Synthetic response/,
  );
  assert.deepEqual(unexpected, []);
} finally {
  phone?.window.close();
  input.close();
  process.stdin.unref();
  clearTimeout(timer);
}
