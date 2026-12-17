import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_SELECTOR_CHARS } from "../../integrations/browser-engine/src/dom-selectors.mjs";
import { validateSteps } from "../../integrations/browser-engine/src/executor.mjs";
import { ValueError } from "../../integrations/browser-engine/src/runtime.mjs";
import { browserTest } from "./fixture.mjs";

const isValueError = (error) => error instanceof ValueError;

browserTest("deep selector can be inspected scoped and clicked", async (f) => {
  await f.page.setContent(
    `${"<div>".repeat(75)}<button onclick="window.clicked=true">Budget edit</button>${"</div>".repeat(75)}`,
  );
  const snap = await f.snapshot();
  const selector = snap.page.controls[0].selector;
  assert.ok(selector.length > 1000);
  assert.ok(selector.length < MAX_SELECTOR_CHARS);
  const inspected = await f.service.handle({
    ...f.req,
    args: { action: "inspect", tabId: f.target, selector },
  });
  assert.equal(inspected.page.matches[0].tag, "button");
  const scoped = await f.service.handle({
    ...f.req,
    args: { action: "snapshot", tabId: f.target, scope: selector },
  });
  await f.execute(scoped, [{ op: "click", selector }]);
  assert.equal(await f.page.evaluate("window.clicked"), true);
  await f.page.locator("button").evaluate((e) => {
    e.parentElement.id = "budget-panel";
  });
  const short = await f.snapshot();
  assert.equal(short.page.controls[0].selector, "#budget-panel > button:nth-of-type(1)");
});

browserTest("panel scroll reveals lazy control without scrolling sibling or page", async (f) => {
  await f.page.setContent(`<style>body{height:3000px}.panel{position:fixed;top:10px;width:200px;height:120px;overflow:auto}#other{left:300px}.inside{height:1000px;width:600px}</style>
          <div id="panel" class="panel"><div class="inside">Editor</div></div>
          <div id="other" class="panel"><div class="inside">Other panel</div></div>
          <script>document.querySelector('#panel').addEventListener('scroll',()=>{
            if(!document.querySelector('#lazy')&&document.querySelector('#panel').scrollTop>300){
              let b=document.createElement('button');b.id='lazy';b.textContent='Set up test';
              b.style='position:absolute;top:650px';b.onclick=()=>window.chosen=true;
              document.querySelector('#panel .inside').append(b);}
          });</script>`);
  let snap = await f.snapshot();
  assert.ok(snap.page.scrollContainers.map((c) => c.selector).includes("#panel"));
  const result = await f.execute(snap, [
    { op: "scroll", selector: "#panel", deltaY: 600 },
    { op: "wait", selector: "#lazy" },
  ]);
  assert.equal(result.results[0].after.y, 600);
  assert.equal(result.results[0].moved, true);
  assert.deepEqual(
    await f.page.evaluate('[scrollY,document.querySelector("#other").scrollTop]'),
    [0, 0],
  );
  await f.execute(result, [{ op: "click", selector: "#lazy" }]);
  assert.equal(await f.page.evaluate("window.chosen"), true);
  snap = await f.snapshot();
  const bottom = await f.execute(snap, [
    { op: "scroll", selector: "#panel", deltaY: 4000, deltaX: 4000 },
  ]);
  assert.equal(bottom.results[0].atBottom, true);
  assert.equal(bottom.results[0].atRight, true);
  const boundary = await f.execute(bottom, [{ op: "scroll", selector: "#panel", deltaY: 4000 }]);
  assert.equal(boundary.results[0].status, "unchanged");
  assert.equal(boundary.results[0].moved, false);
});

browserTest("scroll rejects replaced unobserved and readonly containers", async (f) => {
  await f.page.setContent(
    '<div id="panel" style="height:100px;overflow:auto"><div style="height:1000px">Editor</div></div>',
  );
  let snap = await f.snapshot();
  const step = { op: "scroll", selector: "#panel", deltaY: 200 };
  await assert.rejects(
    f.service.handle({
      ...f.req,
      readonly: true,
      args: { action: "execute", revision: snap.revision, steps: [step] },
    }),
    isValueError,
  );
  await f.page.locator("#panel").evaluate((e) => {
    e.replaceWith(e.cloneNode(true));
  });
  assert.match((await f.execute(snap, [step])).recovery.reason, /Target changed/);
  assert.equal(await f.page.locator("#panel").evaluate((e) => e.scrollTop), 0);
  snap = await f.snapshot();
  await f.page.locator("#panel").evaluate((e) => {
    const x = e.cloneNode(true);
    x.id = "new-panel";
    e.after(x);
  });
  assert.match(
    (await f.execute(snap, [{ ...step, selector: "#new-panel" }])).recovery.reason,
    /Target changed/,
  );
});

browserTest("shift tab uses background page keyboard", async (f) => {
  await f.page.setContent('<input id="one"><input id="two">');
  const snap = await f.snapshot();
  await f.execute(snap, [{ op: "press", selector: "#two", key: "Shift+Tab" }]);
  assert.equal(await f.page.evaluate("document.activeElement.id"), "one");
});

test("bounds and scroll shape", () => {
  validateSteps([{ op: "click", selector: "x".repeat(MAX_SELECTOR_CHARS) }]);
  for (const step of [
    { op: "click", selector: "x".repeat(MAX_SELECTOR_CHARS + 1) },
    { op: "scroll", selector: "#panel" },
    { op: "scroll", selector: "#panel", deltaY: 4001 },
    { op: "scroll", selector: "#panel", deltaY: true },
    { op: "scroll", selector: "#panel", deltaY: 1.5 },
    { op: "click", selector: "#panel", deltaY: 200 },
  ]) {
    assert.throws(() => validateSteps([step]), isValueError, JSON.stringify(step));
  }
});
