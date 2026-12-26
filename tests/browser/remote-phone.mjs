import assert from "node:assert/strict";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { CookieJar } from "jsdom";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";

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
}, 120000);
const remote = (action) => native("remote_control", { action });
let phone;
try {
  const bundle = await buildDesktop();
  const address = (await remote({ kind: "enable" })).url;
  assert.equal(address, "https://phone.example.ts.net:8443");
  const issue = async () => {
    const before = Math.floor(Date.now() / 1000);
    const value = await remote({ kind: "issue", organization: "work", writable: false });
    const after = Math.floor(Date.now() / 1000);
    assert.ok(value.expires >= before + 300 && value.expires <= after + 300);
    return value.code;
  };
  const unexpected = [];
  const jar = new CookieJar();
  const replies = [];
  const send = async (path, options = {}) => {
    const url = new URL(path, address);
    if (url.origin !== address) {
      unexpected.push(url.href);
      throw new Error("Unexpected phone transport");
    }
    const cookie = await jar.getCookieString(url.href);
    const response = await new Promise((done, fail) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: Number(port),
          path: url.pathname + url.search,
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
  const root = await send("/");
  assert.equal(root.status, 307);
  assert.equal(root.headers.get("location"), "/remote");
  const shell = await send("/remote");
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get("content-type"), /text\/html/);
  const page = await shell.text();
  assert.match(page, /<div id="root"><\/div>/);
  const servedLanguage = /<html[^>]* data-display-language="([a-z]+)"/u.exec(page)?.[1];
  assert.equal(servedLanguage, "ko");
  phone = mountDesktop(
    bundle,
    {},
    {
      path: `${address}/remote`,
      visible: true,
      language: "en",
      configureWindow(w) {
        w.document.documentElement.dataset.displayLanguage = servedLanguage;
        w.isTauri = false;
        w.__TAURI_INTERNALS__ = undefined;
        w.fetch = (url, init = {}) => send(String(url), init);
      },
    },
  );
  const { doc, find } = phone;
  const w = doc.defaultView;
  const text = () => doc.body.textContent;
  const composerSelector = 'textarea[aria-label="원격 작업 요청"]';
  const pairForm = () => doc.querySelector("main.remote-login form");
  await find(pairForm, "initial pairing form");
  const pair = async (code) => {
    await phone.field("기기 이름", "Synthetic phone");
    await phone.field("8자리 연결 코드", code);
    (await phone.button("연결")).click();
  };
  const expired = await issue();
  await native("expire_code");
  const before = replies.length;
  await pair(expired);
  const rejection = await find(
    () => doc.querySelector("main.remote-login [role=alert]"),
    "expired code rejection",
  );
  assert.match(rejection.textContent, /\S/);
  assert.deepEqual(
    replies.slice(before).find((reply) => reply.path === "/api/pair"),
    { path: "/api/pair", status: 401 },
  );
  assert.ok(pairForm());
  const code = await issue();
  await pair(code);
  await find(() => !pairForm(), "paired");
  const press = async (label, name) =>
    (
      await find(
        () =>
          [...doc.querySelectorAll("button")].find(
            (el) =>
              !el.disabled &&
              (el.getAttribute("aria-label") === label || el.textContent.includes(label)),
          ),
        name,
      )
    ).click();
  await press("메뉴 열기", "phone menu");
  await press("Reporter", "the shared bot");
  await find(
    () => text().includes("Atelier forecast") && text().includes("Selected organization body"),
    "scoped conversation",
  );
  const cookie = await jar.getCookies(`${address}/api/command`);
  assert.equal(cookie.length, 1);
  assert.ok(cookie[0].httpOnly && cookie[0].secure && cookie[0].sameSite === "strict");
  assert.equal(doc.cookie, "");
  const post = (path, body) =>
    send(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const stale = await post("/api/pair", { code: expired, name: "Second phone" });
  assert.equal(stale.status, 401);
  assert.deepEqual(await stale.json(), { error: "Invalid or expired pairing code" });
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
  await find(() => text().includes("Selected organization body"), "scoped conversation body");
  assert.doesNotMatch(text(), /Family expenses|Personal organization body/);
  const composer = await find(() => doc.querySelector(composerSelector), "read-only composer");
  assert.equal(composer.placeholder, "조회 전용으로 연결되어 있어요");
  assert.equal(composer.disabled, true);
  const paired = (await remote({ kind: "status" })).devices;
  assert.deepEqual(
    paired.map((device) => [device.name, device.organization, device.writable]),
    [["Synthetic phone", "work", false]],
  );
  const after = await remote({ kind: "revoke", id: paired[0].id });
  assert.deepEqual(after.devices, []);
  const revoked = replies.length;
  w.dispatchEvent(new w.Event("online"));
  await find(() => pairForm(), "pairing form after revoke");
  assert.ok(
    replies.slice(revoked).some((reply) => reply.path === "/api/command" && reply.status === 401),
  );
  assert.ok(!doc.querySelector(composerSelector));
  assert.doesNotMatch(text(), /Atelier forecast|Selected organization body|Synthetic response/);
  assert.deepEqual(unexpected, []);
} finally {
  phone?.close();
  input.close();
  process.stdin.unref();
  clearTimeout(timer);
}
