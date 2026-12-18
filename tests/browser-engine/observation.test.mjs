import assert from "node:assert/strict";
import { join } from "node:path";
import { SelectorMemory } from "../../integrations/browser-engine/src/selector-memory.mjs";
import { browserTest } from "./fixture.mjs";

const scoped = (f, options = {}) =>
  f.service.handle({ ...f.req, args: { action: "snapshot", tabId: f.target, ...options } });

browserTest("compact scope and global challenge", async (f) => {
  await f.page.setContent(
    `<main id="work"><button onclick="window.clicked=true">Apply</button></main>${Array.from(
      { length: 300 },
      (_, i) => `<article>Other ${i} ${"text ".repeat(100)}<button>Other</button></article>`,
    ).join("")}`,
  );
  const compact = await scoped(f);
  const full = await scoped(f, { detail: "full" });
  const local = await scoped(f, { scope: "#work" });
  assert.ok(compact.page.truncated.controls);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length);
  assert.equal(local.page.controls.length, 1);
  assert.equal(local.page.text, "Apply");
  const result = await f.service.handle({
    ...f.req,
    args: {
      action: "evaluate",
      revision: local.revision,
      script: "return document.querySelector('#work').innerText",
    },
  });
  assert.equal(result.results, "Apply");
  const refreshed = await scoped(f, { scope: "#work" });
  await f.page.evaluate(
    `document.body.insertAdjacentHTML('beforeend','<input autocomplete=one-time-code>')`,
  );
  await assert.rejects(
    f.execute(refreshed, [{ op: "click", selector: "#work button" }]),
    /Security challenge/,
  );
  assert.equal(await f.page.evaluate("window.clicked"), undefined);
  assert.ok(local.metrics.snapshotMs > 0);
  assert.ok(local.metrics.payloadBytes > 0);
});

browserTest("pruning preserves hidden uploads and visible targets", async (f) => {
  await f.page.setContent(
    `<div style="display:none">${"<button>Hidden</button>".repeat(1000)}<input id="upload" type="file"></div><button id="visible" onclick="window.clicked=true">Visible</button>`,
  );
  const result = await scoped(f);
  assert.deepEqual(
    new Set(result.page.controls.map((x) => x.selector)),
    new Set(["#upload", "#visible"]),
  );
  assert.ok(!result.page.truncated.controls);
  assert.equal(result.fileInputs[0].selector, "#upload");
  await f.execute(result, [{ op: "click", selector: "#visible" }]);
  assert.equal(await f.page.evaluate("window.clicked"), true);
});

browserTest("cloudflare attention is immediate without retry or false article match", async (f) => {
  await f.page.setContent(
    "<title>Cloudflare article</title><article>Cloudflare CAPTCHA and Turnstile guide</article><button>Continue</button>",
  );
  assert.ok(!("userAttention" in (await scoped(f))));
  await f.page.setContent(
    '<title>Just a moment...</title><form id="challenge-form"><p>Checking your browser</p><button onclick="window.clicked=true">Verify</button></form>',
  );
  const snap = await scoped(f);
  assert.equal(snap.userAttention.kind, "cloudflare");
  assert.ok(snap.userAttention.next.includes("immediately"));
  const inspected = await f.service.handle({
    ...f.req,
    args: { action: "inspect", selector: "body" },
  });
  assert.equal(inspected.userAttention.kind, "cloudflare");
  await assert.rejects(
    f.execute(snap, [{ op: "click", selector: "button" }]),
    /Tell the user immediately/,
  );
  assert.equal(await f.page.evaluate("window.clicked"), undefined);
});

browserTest("success hints are isolated no inputs and invalidated", async (f) => {
  const snap = await scoped(f);
  const result = await f.execute(snap, [
    { op: "fill", selector: "input[aria-label=Name]", text: "SECRET_FIXTURE" },
    { op: "click", selector: "button" },
  ]);
  assert.ok(result.rememberedSelectors.length);
  assert.ok(!JSON.stringify(result.rememberedSelectors).includes("SECRET_FIXTURE"));
  const remembered = result.rememberedSelectors.find((x) => x.op === "click");
  await f.execute(result, [remembered]);
  assert.equal(await f.page.evaluate("window.count"), 2);
  assert.deepEqual((await f.snapshot("two")).rememberedSelectors, []);
  await f.page.evaluate(
    `document.querySelector('button').outerHTML=document.querySelector('button').outerHTML`,
  );
  const changed = await scoped(f);
  assert.ok(!changed.rememberedSelectors.some((x) => x.op === "click"));
  await f.page.reload();
  assert.deepEqual((await scoped(f)).rememberedSelectors, []);
});

browserTest("memory expires and closed tab is pruned", async (f) => {
  const now = [0.0];
  f.service.selectorMemory = new SelectorMemory({ clock: () => now[0] });
  const result = await f.execute(await scoped(f), [{ op: "click", selector: "button" }]);
  assert.ok(result.rememberedSelectors.length);
  now[0] += 1801;
  assert.deepEqual((await scoped(f)).rememberedSelectors, []);
  await f.execute(await scoped(f), [{ op: "click", selector: "button" }]);
  await f.page.close();
  await f.service.selectorMemory.prune();
  assert.deepEqual(
    await f.service.selectorMemory.hints(
      [f.req.endpoint, f.req.browserContextId, f.req.sid, f.target],
      null,
    ),
    [],
  );
});

browserTest("scope disappears after success is not reported as failed send", async (f) => {
  await f.page.setContent(
    '<section id="work"><button onclick="window.count=1;this.parentElement.remove()">Apply</button></section>',
  );
  const result = await f.execute(await scoped(f, { scope: "#work" }), [
    { op: "click", selector: "button" },
  ]);
  assert.equal(result.results[0].status, "executed");
  assert.equal(result.needsSnapshot, true);
  assert.equal(await f.page.evaluate("window.count"), 1);
  assert.ok("revision" in (await scoped(f)));
});
