import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateSteps } from "../../integrations/browser-engine/src/executor.mjs";
import { INSPECT } from "../../integrations/browser-engine/src/inspection.mjs";
import { worldOf } from "../../integrations/browser-engine/src/isolated-world.mjs";
import { ValueError } from "../../integrations/browser-engine/src/runtime.mjs";
import { limits } from "../../integrations/browser-engine/src/runtime.mjs";
import { waitFor } from "../support/ui.mjs";
import { HTML, browserTest, patchLimit, tracked } from "./fixture.mjs";

const releaseWait = ({ page }) =>
  page.evaluate(() => {
    const ready = document.createElement("p");
    ready.id = "ready";
    ready.textContent = "ready";
    document.body.append(ready);
  });

const keyOf = (f, sid) => JSON.stringify([f.endpoint, f.req.browserContextId, sid]);
const isNone = (value) => value === null || value === undefined;
const valueError =
  (pattern = /./) =>
  (error) =>
    error instanceof ValueError && pattern.test(error.message);
function holdLongTimers(t) {
  const start = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const held = new Map();
  let elapsed = 0;
  t.mock.method(globalThis, "setTimeout", (fn, delay = 0, ...args) => {
    if (delay < 1000) return start(fn, delay, ...args);
    const handle = start(() => {}, 0);
    held.set(handle, { due: elapsed + delay, fire: () => fn(...args) });
    return handle;
  });
  t.mock.method(globalThis, "clearTimeout", (handle) => {
    held.delete(handle);
    clear(handle);
  });
  return (ms) => {
    elapsed += ms;
    const due = [...held].filter(([, timer]) => timer.due <= elapsed);
    for (const [handle, timer] of due.sort((a, b) => a[1].due - b[1].due)) {
      held.delete(handle);
      timer.fire();
    }
  };
}

browserTest("reload without snapshot keeps target and invalidates previous refs", async (f) => {
  const snap = await f.snapshot();
  await f.page.evaluate("document.querySelector('input').value='unsaved';window.count=5");
  await assert.rejects(
    f.service.handle({ ...f.req, readonly: true, args: { action: "reload", tabId: f.target } }),
    valueError(),
  );
  await assert.rejects(f.service.handle({ ...f.req, args: { action: "reload" } }), valueError());
  const reloaded = await f.service.handle({
    ...f.req,
    args: { action: "reload", tabId: f.target },
  });
  assert.equal(reloaded.targetId, f.target);
  assert.ok(!reloaded.replayedActions);
  assert.equal(await f.page.locator("input[aria-label=Name]").inputValue(), "");
  assert.ok(isNone(await f.page.evaluate("window.count")));
  await assert.rejects(f.execute(snap, [{ op: "click", selector: "button" }]), valueError());
});

browserTest("dynamic file chooser upload without native dialog", async (f) => {
  await f.page.setContent(
    `<button id='pick' onclick="let x=document.createElement('input');x.type='file';x.multiple=true;x.onchange=()=>document.querySelector('output').textContent=Array.from(x.files).map(f=>f.name).join(',');x.click()">Upload images</button><output></output>`,
  );
  const file = join(f.dir, "chooser-fixture.txt");
  writeFileSync(file, "disposable file chooser verification");
  const second = join(f.dir, "chooser-fixture-2.txt");
  writeFileSync(second, "second asset in the same upload batch");
  const snap = await f.snapshot();
  const selector = snap.page.controls.find((c) => c.label === "Upload images").selector;
  const result = await f.service.handle({
    ...f.req,
    uploadFiles: [file, second],
    args: {
      action: "execute",
      revision: snap.revision,
      steps: [{ op: "choose_files", selector }],
    },
  });
  assert.equal(result.results[0].fileCount, 2);
  assert.ok(!result.results[0].published);
  assert.equal(
    await f.page.locator("output").innerText(),
    "chooser-fixture.txt,chooser-fixture-2.txt",
  );
  assert.throws(
    () => validateSteps([{ op: "choose_files", selector: "button" }], true),
    ValueError,
  );
});

browserTest("close only explicit owned same profile tab and preserve other tabs", async (f) => {
  const other = await f.context.newPage();
  const snap = await f.snapshot();
  f.service.workTabs.created(f.req, [{ targetId: f.target }], f.target);
  const close = { ...f.req, args: { action: "close", tabId: f.target, revision: snap.revision } };
  await assert.rejects(f.service.handle({ ...close, readonly: true }), valueError());
  await assert.rejects(
    f.service.handle({ ...close, browserContextId: "another-profile" }),
    valueError(),
  );
  await assert.rejects(f.service.handle({ ...close, sid: "another-conversation" }), valueError());
  await assert.rejects(
    f.service.handle({ ...close, args: { action: "close", revision: snap.revision } }),
    valueError(),
  );
  assert.equal(f.page.isClosed(), false);
  await f.snapshot("two");
  await assert.rejects(f.service.handle(close), valueError(/Another conversation/));
  assert.ok(f.service.selected.delete(keyOf(f, "two")));
  const result = await f.service.handle(close);
  assert.ok(result.closed);
  assert.equal(other.isClosed(), false);
  assert.equal(f.service.snapshots.size, 0);
  const tabs = await f.service.handle({ ...f.req, args: { action: "tabs" } });
  assert.ok(!tabs.tabs.map((t) => t.targetId).includes(f.target));
});

browserTest("batch real fill click upload and revision isolation", async (f) => {
  const snap = await f.snapshot();
  await f.snapshot("two");
  const file = join(f.dir, "fixture.txt");
  writeFileSync(file, "fixture");
  const result = await f.service.handle({
    ...f.req,
    uploadFiles: [file],
    args: {
      action: "execute",
      revision: snap.revision,
      steps: [
        { op: "fill", selector: "input[aria-label=Name]", text: "PLAYWRIGHT_VERIFIED" },
        { op: "click", selector: "button" },
        { op: "assert", selector: "#result", text: "PLAYWRIGHT_VERIFIED" },
        { op: "upload", selector: "input[type=file]" },
      ],
    },
  });
  assert.ok(result.page.text.includes("PLAYWRIGHT_VERIFIED"));
  assert.equal(
    await f.page.locator("input[type=file]").evaluate((e) => e.files[0].name),
    "fixture.txt",
  );
  assert.ok(![...f.service.snapshots.keys()].some((k) => JSON.parse(k)[2] === "two"));
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: {
        action: "execute",
        revision: snap.revision,
        steps: [{ op: "click", selector: "button" }],
      },
    }),
    valueError(),
  );
  assert.equal(await f.page.evaluate("window.count"), 1);
});

browserTest("different tabs progress concurrently without invalidating each other", async (f) => {
  const page2 = await f.context.newPage();
  await page2.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: HTML, contentType: "text/html" }),
  );
  await page2.goto("http://fixture.test/two");
  const [tabs] = await f.service.targets(await f.service.connection(f.endpoint));
  const target2 = tabs.find((t) => t.url.endsWith("/two")).targetId;
  const one = await f.snapshot();
  const two = await f.snapshot("two", target2);

  const slow = tracked(
    f.service.handle({
      ...f.req,
      args: {
        action: "execute",
        revision: one.revision,
        steps: [{ op: "wait", selector: "#ready" }],
      },
    }),
  );
  await waitFor(() => f.service.pageLocks.size || slow.done, "edit started");
  await f.service.handle({
    ...f.req,
    sid: "two",
    args: {
      action: "execute",
      revision: two.revision,
      steps: [{ op: "fill", selector: "input[aria-label=Name]", text: "separate" }],
    },
  });
  assert.equal(slow.done, false);
  await releaseWait(f);
  await slow.promise;
  assert.equal(await page2.locator("input[aria-label=Name]").inputValue(), "separate");
  assert.ok(f.service.snapshots.has(keyOf(f, "two")));
});

browserTest("same conversation can inspect another tab during a slow edit", async (f) => {
  const page2 = await f.context.newPage();
  await page2.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: "<p>Independent tab</p>", contentType: "text/html" }),
  );
  await page2.goto("http://fixture.test/parallel-read");
  const [tabs] = await f.service.targets(await f.service.connection(f.endpoint));
  const target2 = tabs.find((t) => t.url.endsWith("/parallel-read")).targetId;
  const snap = await f.snapshot();

  const slow = tracked(f.execute(snap, [{ op: "wait", selector: "#ready" }]));
  await waitFor(() => f.service.pageLocks.size || slow.done, "edit started");
  const result = await f.service.handle({
    ...f.req,
    args: { action: "inspect", tabId: target2, selector: "body" },
  });
  assert.equal(slow.done, false);
  assert.ok(JSON.stringify(result).includes("Independent tab"));
  assert.equal(f.service.selected.get(keyOf(f, "one"))[0], f.target);
  await releaseWait(f);
  await slow.promise;
});

browserTest("background focus emulation is released after success and error", async (f) => {
  const snap = await f.snapshot();
  const browser = await f.service.connection(f.endpoint);
  const cdp = f.service.focusSessions.get(browser).get(f.target)[1];
  const original = cdp.send;
  let sent = [];
  cdp.send = function (method, params) {
    sent.push([method, params]);
    return original.call(this, method, params);
  };
  const toggles = () =>
    sent.filter((c) => c[0] === "Emulation.setFocusEmulationEnabled").map((c) => c[1].enabled);
  try {
    const result = await f.execute(snap, [
      { op: "fill", selector: "input[aria-label=Name]", text: "background input" },
    ]);
    assert.deepEqual(toggles(), [true, false]);
    assert.ok(!sent.some((c) => c[0] === "Page.bringToFront"));
    sent = [];
    await assert.rejects(f.execute(result, [{ op: "wait", selector: "#absent", timeoutMs: 100 }]));
    assert.deepEqual(toggles(), [true, false]);
  } finally {
    cdp.send = original;
  }
  assert.equal(await f.page.locator("input[aria-label=Name]").inputValue(), "background input");
});

browserTest("tabs bypass pending page operation and timeout releases session", async (f, t) => {
  const snap = await f.snapshot();
  const controlled = await f.service.pageFor(await f.service.connection(f.endpoint), f.target);
  const world = worldOf(controlled);
  const evaluate = world.evaluate;
  const reading = Promise.withResolvers();
  world.evaluate = function (fn, arg) {
    if (fn !== INSPECT) return evaluate.call(this, fn, arg);
    reading.resolve();
    return new Promise(() => {});
  };
  const advance = holdLongTimers(t);
  try {
    const pending = tracked(
      f.service.handle({
        ...f.req,
        args: { action: "inspect", tabId: f.target, selector: "body" },
      }),
    );
    await reading.promise;
    const tabs = await f.service.handle({ ...f.req, args: { action: "tabs" } });
    assert.ok(tabs.tabs.length);
    assert.equal(pending.done, false);
    advance(limits.ACTION_TIMEOUT * 1000);
    await assert.rejects(pending.promise, valueError(/Chrome timed out/));
  } finally {
    world.evaluate = evaluate;
  }
  await assert.rejects(
    f.execute(snap, [{ op: "click", selector: "button" }]),
    valueError(/fresh snapshot/),
  );
  assert.ok(isNone(await f.page.evaluate("window.count")));
  const fresh = await f.snapshot();
  await f.execute(fresh, [{ op: "click", selector: "button" }]);
  assert.equal(await f.page.evaluate("window.count"), 1);
});

browserTest("timeout after write does not replay and bounds cleanup", async (f, t) => {
  const snap = await f.snapshot();
  const guard = f.service.snapshots.get(keyOf(f, "one"))[3];
  const dispose = guard.dispose;
  const cleaning = Promise.withResolvers();
  guard.dispose = () => {
    cleaning.resolve();
    return new Promise(() => {});
  };
  const advance = holdLongTimers(t);
  try {
    await patchLimit("ACTION_TIMEOUT", 4, async () => {
      const failed = tracked(
        f.execute(snap, [
          { op: "click", selector: "button" },
          { op: "wait", selector: "#never", timeoutMs: 20000 },
        ]),
      );
      await f.page.waitForFunction("window.count === 1");
      advance(4000);
      await Promise.race([failed.promise.catch(() => {}), cleaning.promise]);
      advance(4000);
      await assert.rejects(failed.promise, valueError(/Chrome timed out/));
    });
  } finally {
    guard.dispose = dispose;
  }
  assert.equal(await f.page.evaluate("window.count"), 1);
  await assert.rejects(
    f.execute(snap, [{ op: "click", selector: "button" }]),
    valueError(/fresh snapshot/),
  );
  await guard.dispose();
  assert.ok("revision" in (await f.snapshot()));
});

browserTest("foreign profile readonly and uncertain write", async (f) => {
  const snap = await f.snapshot();
  await assert.rejects(
    f.service.handle({ ...f.req, browserContextId: "foreign", args: { action: "tabs" } }),
    valueError(),
  );
  await assert.rejects(
    f.service.handle({
      ...f.req,
      readonly: true,
      args: {
        action: "execute",
        revision: snap.revision,
        steps: [{ op: "click", selector: "button" }],
      },
    }),
    valueError(),
  );
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: {
        action: "execute",
        revision: snap.revision,
        steps: [
          { op: "click", selector: "button" },
          { op: "wait", selector: "#missing", timeoutMs: 150 },
        ],
      },
    }),
  );
  assert.equal(await f.page.evaluate("window.count"), 1);
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: {
        action: "execute",
        revision: snap.revision,
        steps: [{ op: "click", selector: "button" }],
      },
    }),
    valueError(),
  );
});

browserTest("live page updates do not block observed download", async (f) => {
  await f.page.setContent(`<p id="timer">0</p><a download="track.txt"
    href="data:text/plain,TRACK_VERIFIED">Download</a><button id="other">Generating</button>`);
  const snap = await f.snapshot();
  await f.page.evaluate(() => {
    document.querySelector("#other").textContent = "Ready";
    let frame = 0;
    const update = () => {
      frame += 1;
      document.querySelector("#timer").textContent = String(frame);
      window.timer = requestAnimationFrame(update);
    };
    window.timer = requestAnimationFrame(update);
  });
  await f.page.waitForFunction("document.querySelector('#timer').textContent !== '0'");
  const controlledPage = await f.service.pageFor(await f.service.connection(f.endpoint), f.target);
  const download = controlledPage.waitForEvent("download");
  const result = await f.execute(snap, [{ op: "click", selector: "a" }]);
  const received = await download;
  assert.equal(received.suggestedFilename(), "track.txt");
  assert.equal(readFileSync(await received.path(), "utf8"), "TRACK_VERIFIED");
  assert.equal(result.results[0].status, "executed");
  await f.page.evaluate("cancelAnimationFrame(window.timer)");
});

browserTest("changed target identity label destination or item is rejected", async (f, t) => {
  const mutations = [
    "document.querySelector('a').textContent='Delete'",
    "document.querySelector('a').href='http://fixture.test/other'",
    "document.querySelector('span').textContent='Different song'",
    "document.querySelector('a').outerHTML=document.querySelector('a').outerHTML",
    "document.querySelector('li').append(document.querySelector('a').cloneNode(true))",
  ];
  for (const mutation of mutations) {
    await t.test(mutation, async () => {
      await f.page.setContent(`<li><span>Selected song</span><a href="#download"
        onclick="event.preventDefault();window.clicked=true">Download</a></li>`);
      await f.page.evaluate("window.clicked=false");
      const snap = await f.snapshot();
      await f.page.evaluate(mutation);
      const changed = await f.execute(snap, [{ op: "click", selector: "a" }]);
      assert.equal(changed.notExecuted, true);
      assert.match(changed.recovery.reason, /Target/);
      assert.ok(changed.page.controls);
      assert.equal(await f.page.evaluate("window.clicked"), false);
    });
  }
});

browserTest("nested unlabelled menu button tracks its song", async (f) => {
  await f.page.setContent(`<div><span id="song">Selected song</span><div><div><button
    aria-label="more" onclick="window.clicked=true"></button></div></div></div><p id="timer">1</p>`);
  let snap = await f.snapshot();
  await f.page.locator("#timer").evaluate((e) => {
    e.textContent = "2";
  });
  await f.execute(snap, [{ op: "click", selector: "button" }]);
  assert.equal(await f.page.evaluate("window.clicked"), true);
  await f.page.evaluate("window.clicked=false");
  snap = await f.snapshot();
  await f.page.locator("#song").evaluate((e) => {
    e.textContent = "Different song";
  });
  const changed = await f.execute(snap, [{ op: "click", selector: "button" }]);
  assert.match(changed.recovery.reason, /Target changed/);
  assert.equal(await f.page.evaluate("window.clicked"), false);
});

browserTest("plain text popup menu is observed without page scripts", async (f) => {
  await f.page.setContent(`<p id="timer">0</p><div role="tooltip"><div
    onclick="window.selected='download'"><span>Download</span></div></div>`);
  const snap = await f.snapshot();
  const control = snap.page.controls.find((c) => c.label === "Download");
  await f.page.locator("#timer").evaluate((e) => {
    e.textContent = "1";
  });
  await f.execute(snap, [{ op: "click", selector: control.selector }]);
  assert.equal(await f.page.evaluate("window.selected"), "download");
});

browserTest("live inspection after a timer changes without mutation or secrets", async (f) => {
  await f.page.setContent(`<p id="timer">1</p><article><span>Song one</span>
    <button aria-label="more" onclick="window.clicked=true">More</button>
    <input type="password" value="PASSWORD_FIXTURE"><textarea>TEXTAREA_FIXTURE</textarea>
    <div contenteditable="true">EDITABLE_FIXTURE</div><div hidden>HIDDEN_FIXTURE</div></article>`);
  const snap = await f.snapshot();
  await f.page.locator("#timer").evaluate((e) => {
    e.textContent = "2";
  });
  const evaluated = await f.service.handle({
    ...f.req,
    args: {
      action: "evaluate",
      revision: snap.revision,
      script: "return document.querySelector('#timer').textContent",
    },
  });
  assert.equal(evaluated.results, "2");
  const read = await f.service.handle({
    ...f.req,
    readonly: true,
    args: {
      action: "inspect",
      tabId: f.target,
      selector: "button[aria-label=more]",
      ancestors: 1,
    },
  });
  assert.ok(read.readOnly);
  const rendered = JSON.stringify(read);
  assert.ok(rendered.includes("Song one"));
  for (const secret of [
    "PASSWORD_FIXTURE",
    "TEXTAREA_FIXTURE",
    "EDITABLE_FIXTURE",
    "HIDDEN_FIXTURE",
  ]) {
    assert.ok(!rendered.includes(secret), secret);
  }
  assert.ok(isNone(await f.page.evaluate("window.clicked")));
  assert.ok(snap.guidance.includes("inspect"));
  await assert.rejects(
    f.service.handle({ ...f.req, args: { action: "inspect", selector: "button", ancestors: 50 } }),
    valueError(),
  );
});

browserTest("reloaded document and security challenge are rejected", async (f) => {
  let snap = await f.snapshot();
  await f.page.reload();
  const changed = await f.execute(snap, [{ op: "text", selector: "body" }]);
  assert.match(changed.recovery.reason, /Page changed/);
  assert.equal(changed.notExecuted, true);
  snap = await f.snapshot();
  await f.page.evaluate(() => {
    const e = document.createElement("input");
    e.autocomplete = "one-time-code";
    document.body.append(e);
  });
  await assert.rejects(
    f.execute(snap, [{ op: "click", selector: "button" }]),
    valueError(/Security challenge/),
  );
  assert.ok(isNone(await f.page.evaluate("window.count")));
});

browserTest("page script rejects a different document", async (f) => {
  const snap = await f.snapshot();
  await f.page.reload();
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: {
        action: "evaluate",
        revision: snap.revision,
        page: true,
        script: "window.clicked=true",
      },
    }),
    valueError(/Page changed/),
  );
  assert.ok(isNone(await f.page.evaluate("window.clicked")));
});

browserTest("replacement between check and click is not followed", async (f) => {
  const probe = await f.page.$("body");
  const ElementHandle = Object.getPrototypeOf(probe);
  await probe.dispose();
  const click = ElementHandle.click;
  let injected = false;
  ElementHandle.click = async function (...args) {
    injected = true;
    await f.page.evaluate(
      "document.querySelector('button').outerHTML=document.querySelector('button').outerHTML",
    );
    return click.apply(this, args);
  };
  const snap = await f.snapshot();
  try {
    await assert.rejects(f.execute(snap, [{ op: "click", selector: "button", timeoutMs: 150 }]));
  } finally {
    ElementHandle.click = click;
  }
  assert.ok(injected);
  assert.ok(isNone(await f.page.evaluate("window.count")));
  await assert.rejects(
    f.execute(snap, [{ op: "click", selector: "button" }]),
    valueError(/fresh snapshot/),
  );
});

browserTest("open closed tab reopen preserves profile and other tabs", async (f) => {
  await f.context.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: HTML, contentType: "text/html" }),
  );
  const opened = await f.service.handle({
    ...f.req,
    args: { action: "open", url: "http://fixture.test/job" },
  });
  assert.notEqual(opened.targetId, f.target);
  const browser = await f.service.connection(f.endpoint);
  const page = await f.service.pageFor(browser, opened.targetId);
  await page.close();
  const closed = await f.service.handle({ ...f.req, args: { action: "snapshot" } });
  assert.ok(closed.tabClosed);
  const reopened = await f.service.handle({ ...f.req, args: { action: "reopen" } });
  assert.equal(reopened.page.url, "http://fixture.test/job");
  assert.notEqual(reopened.targetId, opened.targetId);
  assert.equal(f.page.isClosed(), false);
  const [tabs] = await f.service.targets(browser);
  assert.equal(
    tabs.find((t) => t.targetId === reopened.targetId).browserContextId,
    f.req.browserContextId,
  );
});

browserTest("uncreatable context never opens a default profile tab", async (f) => {
  const browser = await f.service.connection(f.endpoint);
  const cdp = await browser.newBrowserCDPSession();
  const created = [];
  cdp.on("Target.targetCreated", (event) => created.push(event));
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  await cdp.send("Target.getTargets");
  created.length = 0;
  const original = f.service.targets.bind(f.service);
  try {
    f.service.targets = async (currentBrowser) => {
      const [tabs] = await original(currentBrowser);
      return [
        tabs.map((t) => ({ ...t, browserContextId: "uncreatable-profile" })),
        ["uncreatable-profile"],
      ];
    };
    try {
      await assert.rejects(
        f.service.handle({
          ...f.req,
          browserContextId: "uncreatable-profile",
          args: {
            action: "open",
            url: "http://fixture.test/must-not-open",
          },
        }),
      );
    } finally {
      Reflect.deleteProperty(f.service, "targets");
    }
    const { targetInfos } = await cdp.send("Target.getTargets");
    assert.deepEqual(created, []);
    assert.deepEqual(
      targetInfos.filter((target) => target.url.includes("must-not-open")),
      [],
    );
    assert.equal(f.context.pages().length, 1);
  } finally {
    await cdp.detach();
  }
});

browserTest("a read retries once after the transport drops; a write does not", async (f, t) => {
  const start = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, delay, ...args) =>
    start(fn, delay === 300 ? 0 : delay, ...args),
  );
  const realTargets = f.service.targets.bind(f.service);
  let failures = 1;
  let calls = 0;
  f.service.targets = async (...args) => {
    calls++;
    if (failures-- > 0)
      throw new Error(
        "Protocol error (Target.getTargets): Extension connection changed. Read the new screen first.",
      );
    return realTargets(...args);
  };
  const tabs = await f.service.handle({
    ...f.req,
    extensionTransport: true,
    args: { action: "tabs" },
  });
  assert.ok(tabs.tabs.some((t) => t.targetId === f.target));
  assert.equal(tabs.metrics.transportRetried, true);
  assert.equal(calls, 2);
  failures = 1;
  calls = 0;
  await assert.rejects(
    f.service.handle({
      ...f.req,
      extensionTransport: true,
      args: { action: "execute", revision: "x", steps: [{ op: "click", selector: "button" }] },
    }),
    /Extension connection changed/,
  );
  assert.equal(calls, 1);
});
