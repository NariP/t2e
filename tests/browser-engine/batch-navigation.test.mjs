import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_SELECTOR_CHARS } from "../../integrations/browser-engine/src/dom-selectors.mjs";
import { validateSteps } from "../../integrations/browser-engine/src/executor.mjs";
import { ValueError } from "../../integrations/browser-engine/src/runtime.mjs";
import { browserTest, painted } from "./fixture.mjs";

const screen = (f) => f.service.handle({ ...f.req, args: { action: "screen", tabId: f.target } });
const isValueError = (error) => error instanceof ValueError;

browserTest("one batch scrolls waits clicks once verifies and returns image", async (f) => {
  await f.page.setContent(`<style>#panel{height:120px;width:300px;overflow:auto;position:relative}#inside{height:1500px}</style>
          <div id="panel"><div id="inside">Editor loading</div></div><p id="result"></p>
          <script>document.querySelector('#panel').onscroll=()=>{
            if(window.scheduled)return;window.scheduled=true;
            setTimeout(()=>{let b=document.createElement('button');b.textContent='Create test';b.style='position:absolute;top:650px';
              b.onclick=()=>{window.clicks=(window.clicks||0)+1;document.querySelector('#result').textContent='Saved'};
              document.querySelector('#inside').append(b)},350);
          };</script>`);
  await painted(f.page);
  const snap = await f.snapshot();
  const result = await f.execute(snap, [
    {
      op: "find_click",
      query: "Create test",
      role: "button",
      container: "#panel",
      maxScrolls: 2,
      timeoutMs: 3000,
    },
    { op: "assert", selector: "#result", text: "Saved" },
    { op: "screenshot" },
  ]);
  assert.equal(await f.page.evaluate("window.clicks"), 1);
  assert.equal(result.results[0].scrolls, 1);
  assert.equal(result.results[1].status, "verified");
  assert.equal(result.results[2].status, "captured");
  assert.equal(result.image.mimeType, "image/png");
  assert.equal(result.screen.coordinateSpace, "image pixels");
  assert.notEqual(snap.revision, result.revision);
});

browserTest("dynamic menu and hidden loading condition in one batch", async (f) => {
  await f.page.setContent(`<button id="open" onclick="setTimeout(()=>document.querySelector('#next').hidden=false,100)">Open</button>
          <button id="next" hidden onclick="document.querySelector('#loading').remove()">Continue</button><span id="loading">Loading</span>`);
  const result = await f.execute(await f.snapshot(), [
    { op: "click", selector: "#open" },
    { op: "find_click", query: "Continue", timeoutMs: 2000 },
    { op: "wait", selector: "#loading", state: "hidden" },
    { op: "screenshot" },
  ]);
  assert.equal(result.results.length, 4);
  assert.notEqual(result.image ?? null, null);
});

browserTest("search does not guess retry click or ignore ambiguity", async (f) => {
  await f.page.setContent(
    '<button onclick="window.clicked=true">Create test A</button><button onclick="window.clicked=true">Create test A</button>',
  );
  const ambiguous = await f.execute(await f.snapshot(), [
    { op: "find_click", query: "Create test A", timeoutMs: 300 },
  ]);
  assert.equal(ambiguous.status, "needs_visual_target");
  assert.equal(ambiguous.search.reason, "ambiguous");
  assert.deepEqual(ambiguous.results, []);
  const recovery = await f.execute(await f.snapshot(), [
    { op: "find_click", query: "Create test", timeoutMs: 300 },
  ]);
  assert.equal(recovery.status, "needs_visual_target");
  assert.deepEqual(recovery.results, []);
  assert.ok("image" in recovery);
  assert.equal(await f.page.evaluate("window.clicked"), undefined);
  await f.page.setContent(
    '<button id="once" onclick="window.clicks=(window.clicks||0)+1">Once</button>',
  );
  const snap = await f.snapshot();
  await assert.rejects(
    f.execute(snap, [
      { op: "find_click", query: "Once" },
      { op: "wait", selector: "#never", timeoutMs: 100 },
    ]),
  );
  assert.equal(await f.page.evaluate("window.clicks"), 1);
  await assert.rejects(f.execute(snap, [{ op: "find_click", query: "Once" }]), isValueError);
  assert.equal(await f.page.evaluate("window.clicks"), 1);
});

browserTest(
  "missing semantic role recovers visually without replaying completed step",
  async (f) => {
    await f.page.setContent(`<button id="first" onclick="window.firstClicks=(window.firstClicks||0)+1">Open</button>
          <div onclick="window.second=(window.second||0)+1;document.querySelector('#result').textContent='Saved'">
          <span id="plain">Creative testing</span></div><p id="result"></p>`);
    const snap = await f.snapshot();
    const recovered = await f.execute(snap, [
      { op: "click", selector: "#first" },
      { op: "find_click", query: "Creative testing", timeoutMs: 100 },
    ]);
    assert.equal(recovered.status, "needs_visual_target");
    assert.equal(recovered.resumeFromStep, 1);
    assert.equal(recovered.results.length, 1);
    assert.equal(await f.page.evaluate("window.firstClicks"), 1);
    const box = await f.page.locator("#plain").boundingBox();
    const picked = await f.service.handle({
      ...f.req,
      args: { action: "inspect", revision: recovered.revision, x: box.x + 4, y: box.y + 4 },
    });
    const result = await f.execute(recovered, [
      { op: "click", selector: picked.target.selector },
      { op: "assert", selector: "#result", text: "Saved" },
    ]);
    assert.equal(result.results.at(-1).status, "verified");
    assert.deepEqual(await f.page.evaluate("[window.firstClicks,window.second]"), [1, 1]);
  },
);

browserTest("find returns fresh screen for nonsemantic target", async (f) => {
  await f.page.setContent("<div><span>Creative testing</span></div>");
  const result = await f.service.handle({
    ...f.req,
    args: { action: "find", tabId: f.target, query: "Creative testing", role: "button" },
  });
  assert.equal(result.status, "needs_visual_target");
  assert.ok("image" in result);
  assert.equal(result.search.exactCount, 0);
});

browserTest("screenshot point requires same geometry identity and conversation", async (f) => {
  await f.page.setContent(
    '<button id="target" onclick="window.clicks=(window.clicks||0)+1">Button</button>',
  );
  let box = await f.page.locator("#target").boundingBox();
  const step = { op: "click_point", x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await assert.rejects(f.execute(await f.snapshot(), [step]), /Screenshot target/);
  let current = await screen(f);
  await assert.rejects(
    f.service.handle({
      ...f.req,
      sid: "foreign",
      args: { action: "execute", tabId: f.target, revision: current.revision, steps: [step] },
    }),
    isValueError,
  );
  const result = await f.execute(current, [step, { op: "screenshot" }]);
  assert.equal(await f.page.evaluate("window.clicks"), 1);
  await f.page.locator("#target").evaluate((e) => {
    e.style.marginLeft = "40px";
  });
  await assert.rejects(f.execute(result, [step]), /Screenshot target/);
  current = await screen(f);
  box = await f.page.locator("#target").boundingBox();
  step.x = box.x + box.width / 2;
  await f.page.locator("#target").evaluate((e) => {
    e.replaceWith(e.cloneNode(true));
  });
  await assert.rejects(f.execute(current, [step]), /Screenshot target/);
  assert.equal(await f.page.evaluate("window.clicks"), 1);
});

browserTest("no click path can press a final publish button outside publish", async (f) => {
  await f.page.route("http://fixture.test/final/**", (r) =>
    r.fulfill({
      body: '<button id="publish" onclick="window.published=true">Publish</button>',
      contentType: "text/html",
    }),
  );
  await f.page.goto("http://fixture.test/final/review");
  await assert.rejects(
    f.execute(await f.snapshot(), [{ op: "find_click", query: "Publish" }]),
    /Use publish/,
  );
  const current = await screen(f);
  const box = await f.page.locator("#publish").boundingBox();
  await assert.rejects(
    f.execute(current, [{ op: "click_point", x: box.x + 5, y: box.y + 5 }]),
    /Use publish/,
  );
  assert.equal(await f.page.evaluate("window.published"), undefined);
});

browserTest(
  "point inspection connects plain span but rejects changed or covered target",
  async (f) => {
    await f.page.setContent(
      '<div onclick="window.clicked=(window.clicked||0)+1"><span id="plain">Creative testing</span></div>',
    );
    let current = await screen(f);
    const box = await f.page.locator("#plain").boundingBox();
    const point = { x: box.x + 4, y: box.y + 4 };
    const args = { action: "inspect", tabId: f.target, revision: current.revision, ...point };
    const picked = await f.service.handle({ ...f.req, args });
    assert.equal(picked.target.selector, "#plain");
    assert.equal(await f.page.evaluate("window.clicked"), undefined);
    await f.execute(current, [{ op: "click", selector: picked.target.selector }]);
    assert.equal(await f.page.evaluate("window.clicked"), 1);
    current = await screen(f);
    args.revision = current.revision;
    await f.page.locator("#plain").evaluate((e) => {
      e.textContent = "Other action";
    });
    await assert.rejects(f.service.handle({ ...f.req, args }), /Screenshot point changed/);
    current = await screen(f);
    args.revision = current.revision;
    await f.page.evaluate(
      `document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;inset:0">Cover</div>')`,
    );
    await assert.rejects(f.service.handle({ ...f.req, args }), /Screenshot point changed/);
  },
);

browserTest("image coordinates account for display scale", async (f) => {
  await f.page.setContent(
    '<button id="target" onclick="window.clicked=true">Scaled button</button>',
  );
  const cdp = await f.context.newCDPSession(f.page);
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 800,
      height: 600,
      deviceScaleFactor: 2,
      mobile: false,
    });
    const current = await screen(f);
    const size = current.screen;
    const box = await f.page.locator("#target").boundingBox();
    const x = ((box.x + box.width / 2) * size.imageWidth) / size.width;
    const y = ((box.y + box.height / 2) * size.imageHeight) / size.height;
    await f.execute(current, [{ op: "click_point", x, y }]);
    assert.equal(await f.page.evaluate("window.clicked"), true);
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
  }
});

test("steps with an unbounded query, selector or scroll, a bad coordinate or wait state, or a screenshot that is not last are refused", () => {
  validateSteps([{ op: "click", selector: "x".repeat(MAX_SELECTOR_CHARS) }]);
  for (const steps of [
    [{ op: "find_click", query: "" }],
    [{ op: "find_click", query: "Test", maxScrolls: 9, container: "#panel" }],
    [{ op: "find_click", query: "Test", maxScrolls: 1 }],
    [{ op: "click_point", x: Number.NaN, y: 10 }],
    [{ op: "screenshot" }, { op: "text", selector: "body" }],
    [{ op: "wait", selector: "body", state: "anything" }],
    [{ op: "click", selector: "x".repeat(MAX_SELECTOR_CHARS + 1) }],
    [{ op: "scroll", selector: "#panel" }],
    [{ op: "scroll", selector: "#panel", deltaY: 4001 }],
    [{ op: "scroll", selector: "#panel", deltaY: true }],
    [{ op: "scroll", selector: "#panel", deltaY: 1.5 }],
    [{ op: "click", selector: "#panel", deltaY: 200 }],
  ]) {
    assert.throws(() => validateSteps(steps), isValueError, JSON.stringify(steps));
  }
  assert.throws(() => validateSteps([{ op: "find_click", query: "Test" }], true), isValueError);
});
