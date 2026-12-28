import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { loginCode } from "../../integrations/browser-engine/src/login-code.mjs";
import labels from "../../integrations/chrome-extension/recognition.json" with { type: "json" };

const buttons = JSON.stringify(
  Object.fromEntries(Object.entries(labels).map(([key, { ko, en }]) => [key, [...ko, ...en]])),
);

test("selected page actions list visible same-origin links, update only a reviewed search field and never capture inputs", async () => {
  const fn = (await readFile("integrations/chrome-extension/page-actions.mjs", "utf8"))
    .trim()
    .replace(/^export /, "");
  const dom = new JSDOM(
    '<h1>Welcome</h1><a href="/docs">Docs</a><a href="https://elsewhere.invalid/">Elsewhere</a><form><input type=search><input type=password value="fixture-secret"></form>',
    { url: "https://site.example.test/one", runScripts: "outside-only" },
  );
  dom.window.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 25 }];
  const run = (call) =>
    dom.window.eval(
      `(${fn})(${JSON.stringify({ url: "https://site.example.test/one", ...call })}, ${buttons})`,
    );
  const page = run({ kind: "inspect" });
  assert.equal(page.title, "");
  assert.equal(page.heading, "Welcome");
  assert.equal(page.links.length, 1);
  assert.equal(page.search, false);
  assert.ok(!JSON.stringify(page).includes("fixture-secret"));
  dom.window.document.querySelector("input[type=password]").remove();
  let submits = 0;
  dom.window.document.querySelector("form").onsubmit = () => {
    submits++;
    return false;
  };
  const review = run({ kind: "inspect" });
  assert.equal(review.search, true);
  assert.equal(
    run({ kind: "link", started: review.started, target: "https://elsewhere.invalid/" }).ok,
    false,
  );
  assert.equal(
    run({ kind: "link", started: review.started + 1, target: "https://site.example.test/docs" }).ok,
    false,
  );
  assert.equal(
    run({ kind: "link", started: review.started, target: "https://site.example.test/docs" }).href,
    "https://site.example.test/docs",
  );

  assert.equal(run({ kind: "search", started: review.started, text: "hello" }).ok, true);
  assert.equal(dom.window.document.querySelector("input").value, "hello");
  assert.equal(submits, 0);
  assert.equal(run({ kind: "search", started: review.started + 1, text: "replace" }).ok, false);
  assert.equal(run({ kind: "eval", text: "anything" }).ok, false);
  dom.window.close();
});
test("Chrome actions need an explicit popup grant and stay on the reviewed active tab", async () => {
  const { inspectTab, applyTab } = await import(
    "../../integrations/chrome-extension/selected-tab.mjs"
  );
  let allowed = false;
  let tab = { id: 4, url: "https://site.example.test/docs" };
  const calls = [];
  const chrome = {
    permissions: { request: async () => allowed },
    tabs: {
      query: async () => [tab],
      update: async (id, change) => {
        calls.push({ id, change });
      },
    },
    scripting: {
      executeScript: async (c) => {
        calls.push(c);
        return [
          {
            result: {
              ok: true,
              started: 15,
              links: [{ url: "https://site.example.test/help", label: "Help" }],
              search: true,
            },
          },
        ];
      },
    },
  };
  await assert.rejects(inspectTab(chrome));
  assert.equal(calls.length, 0);
  allowed = true;
  const review = await inspectTab(chrome);
  assert.equal(calls[0].world, "ISOLATED");
  assert.deepEqual(calls[0].args[1], JSON.parse(buttons));
  await applyTab(chrome, review, { kind: "scroll", direction: "down" });
  assert.deepEqual(calls[1].target, { tabId: 4, frameIds: [0] });
  await assert.rejects(
    applyTab(chrome, review, { kind: "navigate", url: "https://site.example.test/other" }),
  );
  tab = { id: 5, url: tab.url };
  await assert.rejects(applyTab(chrome, review, { kind: "scroll", direction: "up" }));
  assert.equal(calls.length, 2);
});
test("attachment and publish require the native picker and a new, same-site, single-use human review", async () => {
  const src = (await readFile("integrations/chrome-extension/page-actions.mjs", "utf8"))
    .trim()
    .replace(/^export /, "");
  const dom = new JSDOM(
    '<form method=post action="/publish"><input id=file type=file><button type=submit>Publish</button></form><button type=button>Show details</button>',
    { url: "https://site.example.test/new", runScripts: "outside-only" },
  );
  const w = dom.window;
  w.HTMLElement.prototype.getClientRects = () => [{ width: 120, height: 30 }];
  const run = (call) =>
    w.eval(`(${src})(${JSON.stringify({ url: w.location.href, ...call })}, ${buttons})`);
  let picked = 0;
  let posts = 0;
  let clicked = 0;
  const file = w.document.querySelector("#file");
  file.showPicker = () => picked++;
  w.document.querySelector("button[type=button]").onclick = () => clicked++;
  w.document.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    posts++;
  };
  const a = run({ kind: "inspect" });
  assert.equal(a.upload, true);
  assert.equal(a.publish, null);
  run({ kind: "button", started: a.started, label: "Show details" });
  assert.equal(clicked, 1);
  run({ kind: "chooseFile", started: a.started });
  assert.equal(picked, 1);
  assert.equal(posts, 0);
  const selected = new w.File(["synthetic"], "approved.txt");
  Object.defineProperty(file, "files", { get: () => [selected], configurable: true });
  const b = run({ kind: "inspect" });
  assert.equal(b.publish.count, 1);
  assert.ok(!JSON.stringify(b).includes("approved.txt"));
  const command = { kind: "publish", started: b.started, ticket: b.publish.ticket };
  assert.equal(run(command).ok, true);
  assert.equal(run(command).ok, false);
  assert.equal(posts, 1);
  const c = run({ kind: "inspect" });
  w.document.querySelector("form").action = "https://other.invalid/publish";
  assert.equal(run({ ...command, ticket: c.publish.ticket }).ok, false);
  assert.equal(posts, 1);
  dom.window.close();
});
test("reusable browser procedures retain only approved action names and a reviewable HTTPS origin", async () => {
  const { record, documentFor, readDocument } = await import(
    "../../integrations/chrome-extension/procedure.mjs"
  );
  const v = record("https://site.example.test/private?token=redacted", [
    "inspect",
    "search",
    "chooseFile",
    "publish",
  ]);
  const doc = documentFor("t2e-browser-report", v);
  assert.ok(!doc.includes("private") && !doc.includes("redacted"));
  assert.deepEqual(readDocument(doc, v.origin), v);
  assert.throws(() => readDocument(doc, "https://another.example.test"));
  assert.throws(() => record(v.origin, ["eval"]));
  assert.throws(() => documentFor("../other", v));
  assert.throws(() => readDocument(doc.replace('"search"', '"shell"'), v.origin));
});
test("grouped Chrome opens use the explicit conversation key, reuse its group, and cannot merge another conversation", async () => {
  const { openRequestedTab } = await import("../../integrations/chrome-extension/open-tab.mjs");
  const groups = new Map();
  const session = {};
  let tab = 0;
  const acks = [];
  const api = {
    permissions: { contains: async () => true },
    storage: {
      local: { get: async () => ({ token: "fixture", paused: false }) },
      session: {
        get: async (k) => ({ [k]: session[k] }),
        set: async (d) => Object.assign(session, d),
      },
    },
    tabs: {
      create: async () => ({ id: ++tab, windowId: 2 }),
      group: async ({ groupId, tabIds }) => {
        const id = groupId ?? groups.size + 10;
        groups.set(id, [...(groups.get(id) || []), tabIds]);
        return id;
      },
      remove: async () => {},
    },
    tabGroups: { get: async (id) => ({ id, windowId: 2 }), update: async () => {} },
    runtime: { sendNativeMessage: async (_host, body) => acks.push(body) },
  };
  const send = (key, title) =>
    openRequestedTab(api, "fixture", {
      type: "openUrl",
      request: "a".repeat(32),
      url: "https://fixture.test/doc",
      group: { key, title },
    });
  await send("1".repeat(64), "Weekly");
  await send("1".repeat(64), "Weekly");
  await send("2".repeat(64), "Weekly");
  assert.deepEqual([...groups.values()], [[1, 2], [3]]);
  assert.equal(acks.filter((a) => a.opened).length, 3);
  assert.ok(acks.every((ack) => !("reason" in ack)));
  api.permissions.contains = async () => false;
  await send("invalid", "Separate");
  assert.equal(acks.at(-1).opened, false);
  assert.ok(!("reason" in acks.at(-1)));
  await send("3".repeat(64), "Separate");
  assert.equal(acks.at(-1).action, "ackOpen");
  assert.equal(acks.at(-1).reason, "tab_groups_permission_required");
  assert.equal(tab, 3);
  assert.equal(acks.at(-1).opened, false);
});
test("popup saves a reviewable recipe and one redacted receipt after a deliberate publish", async () => {
  const { pageControls } = await import("../../integrations/chrome-extension/popup-page.mjs");
  const win = new JSDOM(
    '<button id="inspect"></button><div id="page-actions"></div><p id="error"></p>',
  ).window;
  const doc = win.document;
  const state = { token: "paired-a" };
  const shared = [];
  let posts = 0;
  const ko = JSON.parse(
    await readFile("integrations/chrome-extension/_locales/ko/messages.json", "utf8"),
  );
  const api = {
    i18n: {
      getUILanguage: () => "ko",
      getMessage: (key, values) => ko[key].message.replace(/\$(\d)/gu, (_, n) => values[n - 1]),
    },
    runtime: {
      sendNativeMessage: async (_host, data) => {
        shared.push(data);
        return { ok: true };
      },
    },
    permissions: { request: async () => true },
    tabs: { query: async () => [{ id: 2, url: "https://site.example.test/new?private=session" }] },
    scripting: {
      executeScript: async ({ args }) => {
        const a = args[0];
        if (a.kind === "publish") {
          posts++;
          return [{ result: { ok: true, submitted: true } }];
        }
        return [
          {
            result: {
              ok: true,
              started: 12,
              title: "Fixture",
              heading: "Hello",
              links: [],
              buttons: [],
              upload: true,
              publish: { ticket: "a", count: 1, destination: "https://site.example.test/publish" },
            },
          },
        ];
      },
    },
    storage: {
      session: {
        get: async (k) => ({ [k]: { grant: "b".repeat(32), origin: "https://site.example.test" } }),
      },
      local: { get: async (k) => ({ [k]: state[k] }), set: async (v) => Object.assign(state, v) },
    },
  };
  const refresh = pageControls(api, doc, async () => true);
  refresh(true);
  await doc.getElementById("inspect").onclick();
  const button = (s) => [...doc.querySelectorAll("button")].find((el) => el.textContent === s);
  await button("게시 내용 검토").onclick();
  assert.equal(posts, 0);
  assert.match(
    doc.getElementById("error").textContent,
    /파일 1개.*https:\/\/site.example.test\/publish/,
  );
  assert.ok(button("게시 내용 검토").nextElementSibling === button("선택한 파일 게시 확정"));
  await button("선택한 파일 게시 확정").onclick();
  await button("검토한 단계 저장").onclick();
  assert.equal(posts, 1);
  assert.equal(shared.length, 0);
  await button("마지막 단계 결과 공유").onclick();
  assert.equal(doc.getElementById("error").textContent, "대화에서 실행 결과를 확인할 수 있어요.");
  assert.deepEqual(shared, [
    {
      protocol: 1,
      action: "shareReview",
      token: "paired-a",
      grant: "b".repeat(32),
      step: "publish",
      state: "dispatched",
    },
  ]);
  assert.ok(!JSON.stringify(state).includes("private=session"));
  assert.ok(JSON.stringify(state).includes("dispatched"));
  assert.ok(JSON.stringify(state).includes("t2e-browser"));
  await doc.getElementById("inspect").onclick();
  await button("저장한 절차 보기").onclick();
  assert.equal(doc.getElementById("error").textContent, "탭 검토 → 게시");
  state.token = "paired-b";
  await doc.getElementById("inspect").onclick();
  assert.ok(!button("저장한 절차 보기"));
  win.close();
});

test("embedded login inspection identifies the challenge, never the code or a reflected heading", async () => {
  const source = async (path) => (await readFile(path, "utf8")).trim().replace(/^export /, "");
  const page = await source("integrations/chrome-extension/page-actions.mjs");
  const fill = loginCode.toString();
  const url = "https://fixture.test/sign-in";
  const dom = new JSDOM('<h1>Login</h1><input autocomplete="one-time-code">', {
    url,
    runScripts: "outside-only",
  });
  try {
    const w = dom.window;
    w.HTMLElement.prototype.getClientRects = () => [{ width: 100, height: 25 }];
    const run = (fn, request) => w.eval(`(${fn})(${JSON.stringify(request)}, ${buttons})`);
    const inspect = () => run(page, { kind: "inspect", url });
    assert.equal(inspect().loginCode, true);
    const ticket = "single";
    const target = run(fill, { action: "code_prepare", ticket });
    assert.equal(target.address, "https://fixture.test");
    const response = run(fill, { action: "code_fill", ticket, code: "7Q4X19" });
    assert.equal(response.status, "filled");
    const input = w.document.querySelector("input");
    assert.equal(input.value, "7Q4X19");
    w.document.querySelector("h1").textContent = input.value;
    assert.doesNotMatch(JSON.stringify([response, inspect()]), /7Q4X19/);
    assert.equal(inspect().heading, "[REDACTED]");
    const heading = w.document.querySelector("h1");
    heading.textContent = `Retry ${input.value} please`;
    run(fill, { action: "code_screen" });
    assert.equal(heading.textContent, "Retry •••••• please");
    run(fill, { action: "code_restore" });
    assert.equal(heading.textContent, `Retry ${input.value} please`);
    assert.equal(inspect().heading, "Retry [REDACTED] please");
    assert.equal(run(fill, { action: "code_fill", ticket, code: "7Q4X19" }).status, "changed");
  } finally {
    dom.window.close();
  }
});
