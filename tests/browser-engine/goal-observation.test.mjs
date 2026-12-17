import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import { ObservationProtocol } from "../../integrations/browser-engine/src/observation-protocol.mjs";
import { ValueError } from "../../integrations/browser-engine/src/runtime.mjs";

const HOOKS = `export async function load(url, context, next) {
  const result = await next(url, context);
  if (!url.endsWith('/src/worker.mjs')) return result;
  const original = String(result.source);
  const source = original.replace(/(import \\{[^}]*?)\\bcapture\\b([^}]*\\} from ['"]\\.\\/observation\\.mjs['"];)/, '$1capture as realCapture$2') +
    '\\nlet captureOverride = null;\\nexport const setCaptureForTest = fn => { captureOverride = fn; };\\n' +
    'function capture(...args) { return captureOverride ? captureOverride(...args) : realCapture(...args); }\\n';
  if (source.indexOf('capture as realCapture') < 0) throw new Error('worker.mjs capture import not found');
  return {...result, source};
}`;
register(`data:text/javascript,${encodeURIComponent(HOOKS)}`);
const { browserTest } = await import("./fixture.mjs");
const { setCaptureForTest } = await import("../../integrations/browser-engine/src/worker.mjs");

const isValueError = (error) => error instanceof ValueError;
const call = (f, args) => f.service.handle({ ...f.req, args: { tabId: f.target, ...args } });

browserTest("connection probe does not request a new browser connection", async (f) => {
  const endpoint = "ws://127.0.0.1:9999/devtools/browser/test";
  f.service.connection = async () => {
    throw new assert.AssertionError({ message: "no socket" });
  };
  let missing;
  let live;
  try {
    missing = await f.service.handle({ control: "connection_state", endpoint });
    live = await f.service.handle({ control: "connection_state", endpoint: f.endpoint });
    let resolve;
    const pending = new Promise((r) => {
      resolve = r;
    });
    pending.done = false;
    f.service.connectTasks.set(endpoint, pending);
    assert.equal(
      (await f.service.handle({ control: "connection_state", endpoint })).connecting,
      true,
    );
    resolve(null);
    pending.done = true;
    assert.equal(
      (await f.service.handle({ control: "connection_state", endpoint })).connecting,
      false,
    );
    f.service.connectTasks.delete(endpoint);
  } finally {
    Reflect.deleteProperty(f.service, "connection");
  }
  assert.deepEqual(missing, { connected: false, connecting: false });
  assert.equal(live.connected, true);
});

browserTest("bad step fields do not consume revision or partially execute", async (f) => {
  await f.page.setContent(
    '<input aria-label="Name"><select aria-label="Page size"><option value="10">10</option><option value="25">25</option></select>',
  );
  const snap = await call(f, { action: "snapshot", view: "controls" });
  const [name, size] = snap.page.controls.map((c) => c.selector);
  await assert.rejects(
    call(f, { action: "execute", steps: [{ op: "fill", selector: name, text: "no" }] }),
    /Missing revision/,
  );
  for (const bad of [
    { type: "select", selector: size, value: "25" },
    { op: "select", selector: size, text: "25" },
  ]) {
    await assert.rejects(
      call(f, {
        action: "execute",
        revision: snap.revision,
        steps: [{ op: "fill", selector: name, text: "must not run" }, bad],
      }),
      /No steps ran/,
    );
    assert.equal(await f.page.locator("input").inputValue(), "");
  }
  const result = await call(f, {
    action: "execute",
    revision: snap.revision,
    response: "result",
    steps: [{ op: "select", selector: size, value: "25" }],
  });
  assert.equal(result.results[0].status, "executed");
  assert.equal(await f.page.locator("select").inputValue(), "25");
});

browserTest("native v2 default keeps readable table refs and legacy full escape", async (f) => {
  await f.page.setContent(
    '<main><input aria-label="Search"><table><thead><tr><th>Name</th><th>Office</th></tr></thead><tbody><tr><td>Airi</td><td>Tokyo</td></tr></tbody></table></main>',
  );
  f.req.observationProtocol = 2;
  const snap = await call(f, { action: "snapshot" });
  assert.equal(snap.page.view, "controls");
  const table = snap.page.regions.find((r) => r.tag === "table");
  assert.deepEqual(table.columns, ["Name", "Office"]);
  const read = await call(f, {
    action: "execute",
    revision: snap.revision,
    response: "result",
    steps: [{ op: "text", selector: table.selector }],
  });
  assert.ok(read.results[0].text.includes("Tokyo"));
  const full = await call(f, { action: "snapshot", detail: "full" });
  assert.ok(!("observation" in full));
  assert.ok(full.page.text.includes("Tokyo"));
});

browserTest("outline scope refs batch and result without another capture", async (f) => {
  await f.page.setContent(`<nav aria-label="Navigation"><button>Home</button></nav>
          <main><section aria-label="Delivery settings"><input aria-label="Recipient">
          <button onclick="document.querySelector('output').textContent='Saved';window.count=(window.count||0)+1">Save</button><output></output></section></main>`);
  const outline = await call(f, { action: "snapshot", view: "outline" });
  const region = outline.page.regions.find((x) => x.label === "Delivery settings").selector;
  assert.ok(region.startsWith("@e"));
  const controls = await call(f, {
    action: "snapshot",
    view: "controls",
    scope: region,
    revision: outline.revision,
  });
  assert.equal(controls.page.text, "");
  assert.equal(controls.page.controls.length, 2);
  const [name, save] = controls.page.controls.map((c) => c.selector);
  let result;
  setCaptureForTest(() => {
    throw new assert.AssertionError({ message: "result-only must not capture" });
  });
  try {
    result = await call(f, {
      action: "execute",
      revision: controls.revision,
      response: "result",
      steps: [
        { op: "fill", selector: name, text: "@e999 literal user text" },
        { op: "click", selector: save },
        { op: "assert", selector: "output", text: "Saved" },
      ],
    });
  } finally {
    setCaptureForTest(null);
  }
  assert.equal(result.results.at(-1).status, "verified");
  assert.ok(!("revision" in result));
  assert.equal(await f.page.locator("input").inputValue(), "@e999 literal user text");
  const recovery = await call(f, {
    action: "execute",
    revision: controls.revision,
    steps: [{ op: "click", selector: save }],
  });
  assert.equal(recovery.notExecuted, true);
  assert.deepEqual(recovery.results, []);
  assert.notEqual(recovery.revision, controls.revision);
  assert.equal(recovery.page.view, "controls");
  assert.equal(await f.page.evaluate("window.count"), 1);
});

browserTest("delta reconstructs full observation and full resets context", async (f) => {
  const snap = await call(f, { action: "snapshot", view: "controls" });
  const button = snap.page.controls.find((c) => c.label === "Apply").selector;
  const result = await call(f, {
    action: "execute",
    revision: snap.revision,
    steps: [{ op: "click", selector: button }],
  });
  assert.equal(result.observation.mode, "delta");
  assert.equal(result.observation.baseRevision, snap.revision);
  const rebuilt = { ...snap.page, ...result.page };
  for (const key of result.observation.removedFields) {
    assert.ok(key in rebuilt, key);
    Reflect.deleteProperty(rebuilt, key);
  }
  const full = await call(f, { action: "snapshot", view: "controls", response: "full" });
  assert.deepEqual(rebuilt, full.page);
  assert.equal(full.observation.mode, "full");
});

browserTest("refs reject other session tab and recycled identity", async (f) => {
  const snap = await call(f, { action: "snapshot", view: "controls" });
  const ref = snap.page.controls.find((c) => c.label === "Apply").selector;
  const args = {
    action: "execute",
    revision: snap.revision,
    steps: [{ op: "click", selector: ref }],
  };
  await assert.rejects(f.service.handle({ ...f.req, sid: "foreign", args }), isValueError);
  await assert.rejects(call(f, { ...args, tabId: "foreign" }), /reference expired/);
  await f.page.locator("button").evaluate((e) => {
    e.replaceWith(e.cloneNode(true));
  });
  assert.match((await call(f, args)).recovery.reason, /Target changed/);
  assert.equal(await f.page.evaluate("window.count"), undefined);
});

browserTest("next observation reads new dialog without additional roundtrip", async (f) => {
  await f.page.setContent(`<button onclick="document.querySelector('dialog').show()">Edit</button>
            <dialog aria-label="Options"><button>Confirm</button></dialog>`);
  const snap = await call(f, { action: "find", query: "Edit", view: "controls" });
  const nextView = await call(f, {
    action: "execute",
    revision: snap.revision,
    steps: [{ op: "click", selector: snap.page.lookup.selected }],
    observe: { view: "controls", scope: "dialog[open]" },
  });
  assert.deepEqual(
    nextView.page.controls.map((c) => c.label),
    ["Confirm"],
  );
  assert.equal(nextView.observation.mode, "full");
  assert.equal(await f.page.evaluate("scrollY"), 0);
});

browserTest("global challenge and invalid next observation stop before click", async (f) => {
  const snap = await call(f, { action: "snapshot", view: "controls" });
  const ref = snap.page.controls.find((c) => c.label === "Apply").selector;
  await assert.rejects(
    call(f, {
      action: "execute",
      revision: snap.revision,
      steps: [{ op: "click", selector: ref }],
      observe: { view: "unknown" },
    }),
    /view must/,
  );
  await f.page.evaluate(
    `document.body.insertAdjacentHTML('beforeend','<input autocomplete=one-time-code>')`,
  );
  await assert.rejects(
    call(f, {
      action: "execute",
      revision: snap.revision,
      steps: [{ op: "click", selector: ref }],
      response: "result",
    }),
    /Security challenge/,
  );
  assert.equal(await f.page.evaluate("window.count"), undefined);
});

browserTest("same url navigation keeps unsaved form", async (f) => {
  await f.page.locator("input[aria-label=Name]").fill("keep my work");
  const snap = await f.snapshot();
  const result = await call(f, { action: "navigate", revision: snap.revision, url: f.page.url() });
  assert.equal(result.results[0].status, "already_at_url");
  assert.equal(await f.page.locator("input[aria-label=Name]").inputValue(), "keep my work");
});

test("json only transport replay and no cross target delta", () => {
  const protocol = new ObservationProtocol();
  const state = {
    url: "https://example.test",
    view: "controls",
    scope: null,
    detail: "compact",
    controls: [{ selector: "body > main > button", label: "Save" }],
  };
  const first = protocol.encode(state, "r1", "tab-one");
  const ref = first.page.controls[0].selector;
  assert.equal(
    protocol.resolve({ revision: "r1", selector: ref }).selector,
    "body > main > button",
  );
  const same = protocol.encode(JSON.parse(JSON.stringify(state)), "r2", "tab-one", {
    baseRevision: "r1",
  });
  assert.deepEqual(same.page, {});
  assert.equal(same.observation.mode, "delta");
  const foreign = protocol.encode(state, "r3", "tab-two", { baseRevision: "r2" });
  assert.equal(foreign.observation.mode, "full");
});
