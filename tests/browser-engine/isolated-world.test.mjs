import assert from "node:assert/strict";
import { worldOf } from "../../integrations/browser-engine/src/isolated-world.mjs";
import { browserTest } from "./fixture.mjs";

const SPY = `(() => {
  window.__seen = [];
  const spy = (o, n) => { const orig = o[n]; o[n] = function (...a) { if (!/onclick/.test(new Error().stack)) window.__seen.push(n); return orig.apply(this, a); }; };
  for (const [o, n] of [[Document.prototype, 'querySelector'], [Document.prototype, 'querySelectorAll'], [Element.prototype, 'querySelector'],
    [Element.prototype, 'querySelectorAll'], [Element.prototype, 'getBoundingClientRect'], [Element.prototype, 'getClientRects'],
    [Element.prototype, 'closest'], [Element.prototype, 'matches'], [window, 'getComputedStyle'], [Document.prototype, 'createTreeWalker'],
    [Document.prototype, 'elementFromPoint']]) spy(o, n);
})()`;

browserTest("engine reads, checks and actions are invisible to page script hooks", async (f) => {
  await f.page.evaluate(SPY);
  const snap = await f.snapshot();
  await f.execute(snap, [
    { op: "fill", selector: "input[aria-label=Name]", text: "quiet" },
    { op: "click", selector: "button" },
  ]);
  const fresh = await f.snapshot();
  await f.service.handle({
    ...f.req,
    args: { action: "inspect", selector: "button", ancestors: 1 },
  });
  await f.service.handle({
    ...f.req,
    args: {
      action: "evaluate",
      revision: fresh.revision,
      script: "return document.querySelector('#result').textContent",
    },
  });
  assert.equal(await f.page.locator("#result").innerText(), "quiet");
  assert.deepEqual(await f.page.evaluate("window.__seen"), []);
});

browserTest("agent scripts run isolated unless page access is requested", async (f) => {
  await f.page.evaluate("window.secret = 42");
  let snap = await f.snapshot();
  const isolated = await f.service.handle({
    ...f.req,
    args: {
      action: "evaluate",
      revision: snap.revision,
      script:
        "return {dom: document.querySelector('button').textContent, secret: window.secret ?? null}",
    },
  });
  assert.deepEqual(isolated.results, { dom: "Apply", secret: null });
  snap = await f.snapshot();
  const page = await f.service.handle({
    ...f.req,
    args: {
      action: "evaluate",
      revision: snap.revision,
      page: true,
      script: "return window.secret",
    },
  });
  assert.equal(page.results, 42);
});

browserTest(
  "isolated world is recreated after navigation and shared by concurrent calls",
  async (f) => {
    const world = worldOf(f.page);
    const [a, b] = await Promise.all([
      world.evaluate(() => document.title),
      world.evaluate(() => location.href),
    ]);
    assert.equal(typeof a, "string");
    assert.equal(b, "http://fixture.test/");
    await f.page.goto("http://fixture.test/?again");
    assert.equal(await world.evaluate(() => location.href), "http://fixture.test/?again");
    const handle = await world.evaluateHandle(() => ({ n: 1 }));
    assert.equal(await handle.evaluate((o, add) => o.n + add.k, { k: 2 }), 3);
    const other = await world.evaluateHandle(() => ({ n: 5 }));
    assert.equal(await world.evaluate(({ x, y }) => x.n + y.n, { x: handle, y: other }), 6);
    await handle.dispose();
    await other.dispose();
    await assert.rejects(
      handle.evaluate((o) => o.n),
      /released/,
    );
  },
);
