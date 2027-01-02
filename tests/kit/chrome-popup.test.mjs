import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const extension = new URL("../../integrations/chrome-extension/", import.meta.url);
const html = await readFile(new URL("popup.html", extension), "utf8");
const css = await readFile(new URL("popup.css", extension), "utf8");
const settled = () => new Promise((resolve) => setImmediate(resolve));

async function popup(t, initial, language = "ko") {
  const messagesByName = await readFile(
    new URL(`_locales/${language}/messages.json`, extension),
    "utf8",
  ).then(JSON.parse);
  const { window } = new JSDOM(html);
  const doc = window.document;
  const style = doc.createElement("style");
  style.textContent = css;
  doc.head.append(style);
  const el = (id) => doc.getElementById(id);
  const messages = [];
  const storage = { token: initial ? "test-token" : null, paused: initial === "paused" };
  let status = initial;
  const tab = { id: 3, url: "https://example.invalid/path?private=1" };
  const chrome = {
    i18n: {
      getUILanguage: () => language,
      getMessage: (key, value) => messagesByName[key].message.replace("$1", () => String(value[0])),
    },
    storage: {
      local: {
        get: async () => ({ ...storage }),
        set: async (patch) => Object.assign(storage, patch),
      },
    },
    runtime: {
      async sendNativeMessage(host, request) {
        assert.equal(host, "app.t2e.browser");
        messages.push(request);
        if (request.action === "pair") {
          if (request.code === "expired1")
            return { ok: false, error: "Invalid or expired pairing code" };
          status = "paired";
          return { ok: true, token: "test-token" };
        }
        assert.equal(request.token, "test-token");
        if (request.action === "status" && status === "offline") {
          return { ok: false, error: "Desktop host unavailable" };
        }
        if (request.action === "pause") status = "paused";
        if (request.action === "resume") status = "paired";
        return { ok: true, status, origin: request.origin };
      },
    },
    tabs: { query: async () => [tab] },
    permissions: { request: async ({ permissions }) => permissions.includes("tabGroups") },
  };
  for (const [key, value] of Object.entries({ document: doc, FormData: window.FormData, chrome })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.after(() => window.close());
  const entry = new URL(doc.querySelector('script[type="module"]').getAttribute("src"), extension);
  entry.searchParams.set("test", t.name);
  await import(entry.href);
  await settled();
  function checkState(label, paired, paused = false) {
    assert.equal(el("status").textContent, label);
    for (const [id, visible] of Object.entries({
      pair: !paired,
      controls: paired,
      pause: paired && !paused,
      resume: paused,
    })) {
      assert.equal(el(id).hidden, !visible, id);
      assert.equal(window.getComputedStyle(el(id)).display === "none", !visible, id);
    }
    for (const id of ["inspect", "shareTab"]) assert.equal(el(id).disabled, !paired || paused, id);
  }
  async function pair(code) {
    el("pair").elements.namedItem("code").value = code;
    el("pair").requestSubmit();
    await settled();
  }
  return { doc, el, messages, checkState, pair, chrome, tab };
}

test("Korean T2E popup has a branded header, accessible controls and both color schemes", async (t) => {
  const { doc, el } = await popup(t);
  assert.ok(doc.querySelector('header img[src="icon.png"][alt="T2E"][width="28"][height="28"]'));
  assert.equal(doc.documentElement.lang, "ko");
  assert.equal(doc.title, "T2E 연결");
  assert.equal(doc.querySelector("header h1").textContent, "T2E Browser");
  assert.ok(doc.querySelector('header #status[role="status"]'));
  assert.ok(doc.querySelector('#error[role="alert"]'));
  assert.ok(doc.querySelector('#pair input[name="code"][required][autocomplete="off"]'));
  assert.match(el("pair").textContent, /T2E 연결 코드/);
  assert.match(el("pair").textContent, /티투이에 연결/);
  assert.ok(el("controls").contains(el("page-actions")));
  for (const [id, label] of Object.entries({
    inspect: "이 탭 검토",
    shareTab: "현재 사이트 공유",
    pause: "일시정지",
    resume: "다시 연결",
    revoke: "연결 해제",
  })) {
    assert.equal(el(id).textContent.trim(), label);
  }
  assert.ok(doc.querySelector('link[rel="stylesheet"][href="popup.css"]'));
  assert.equal(doc.defaultView.getComputedStyle(doc.body).width, "312px");
  const rules = [...doc.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
  const tokens = (rule) =>
    Object.fromEntries(
      [...rule.style]
        .filter((name) => name.startsWith("--"))
        .map((name) => [name, rule.style.getPropertyValue(name)]),
    );
  const light = tokens(rules.find((rule) => rule.selectorText === ":root"));
  const dark = tokens(
    rules.find((rule) => rule.media?.mediaText === "(prefers-color-scheme: dark)").cssRules[0],
  );
  assert.equal(
    doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue("--background"),
    light["--background"],
  );
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).sort());
  for (const name of ["--background", "--text", "--card", "--border"])
    assert.notEqual(dark[name], light[name], name);
});

for (const [status, label, paired, paused] of [
  ["unpaired", "연결 필요", false, false],
  ["paired", "연결됨", true, false],
  ["paused", "일시정지됨", true, true],
  ["pending", "pending", false, false],
]) {
  test(`popup shows the correct actions for ${status}`, async (t) => {
    const { checkState } = await popup(t, status);
    checkState(label, paired, paused);
  });
}

test("a fresh profile accepts an eight-character code, pauses, resumes and disconnects", async (t) => {
  const { el, checkState, messages, pair } = await popup(t);
  checkState("연결 필요", false);
  await pair("01234567");
  assert.deepEqual(messages[0], { protocol: 1, action: "pair", code: "01234567" });
  assert.equal(el("pair").elements.namedItem("code").value, "");
  checkState("연결됨", true);
  await el("pause").onclick();
  checkState("일시정지됨", true, true);
  await el("resume").onclick();
  checkState("연결됨", true);
  await el("revoke").onclick();
  assert.equal(messages.at(-1).action, "revoke");
  checkState("연결 필요", false);
});

test("an expired code leaves pairing available for a desktop-issued hex code", async (t) => {
  const { el, checkState, pair, messages } = await popup(t);
  await pair("expired1");
  assert.match(el("error").textContent, /연결 코드.*만료/);
  checkState("연결 필요", false);
  await pair("0011223344556677");
  assert.equal(messages[1].code, "0011223344556677");
  assert.equal(el("error").textContent, "");
  checkState("연결됨", true);
});

test("sharing exposes only the site origin and permission prompts have Korean feedback", async (t) => {
  const { el, chrome, tab, messages } = await popup(t, "paired");
  el("shareTab").click();
  await settled();
  assert.equal(messages.find((m) => m.action === "shareTab").origin, "https://example.invalid");
  assert.equal(el("error").textContent, "공유 완료: https://example.invalid");
  tab.url = "chrome://settings";
  el("shareTab").click();
  await settled();
  assert.equal(el("error").textContent, "웹페이지(HTTP/HTTPS) 탭에서 열어 주세요.");
  assert.equal(messages.filter((m) => m.action === "shareTab").length, 1);
  chrome.permissions.request = async () => false;
  await el("inspect").onclick();
  assert.match(el("error").textContent, /권한/);
});

test("an unavailable desktop app does not leave the popup checking indefinitely", async (t) => {
  const { el } = await popup(t, "offline");
  assert.equal(el("status").textContent, "확인 실패");
  assert.match(el("error").textContent, /티투이.*다시 시도/);
});

test("English popup follows Chrome's UI language", async (t) => {
  const { doc, el, checkState } = await popup(t, "paired", "en");
  assert.equal(doc.title, "Connect T2E");
  checkState("Connected", true);
  assert.equal(el("inspect").textContent, "Review this tab");
  el("shareTab").click();
  await settled();
  assert.equal(el("error").textContent, "Shared: https://example.invalid");
});
