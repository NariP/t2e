import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotOptions } from "../../integrations/browser-engine/src/observation.mjs";
import { browserTest } from "./fixture.mjs";

const find = (f, query = "A/B test", options = {}) =>
  f.service.handle({
    ...f.req,
    readonly: true,
    args: {
      action: "find",
      tabId: f.target,
      query,
      ...options,
    },
  });

browserTest("late exact target reuses identity guard", async (f) => {
  await f.page.setContent(
    `<main>${"<button>Other</button>".repeat(300)}<button id="test" onclick="window.clicked=true">A/B test</button></main>`,
  );
  let found = await find(f, "A/B test", { role: "button" });
  const lookup = found.page.lookup;
  assert.equal(lookup.selected, "#test");
  assert.equal(lookup.candidates.length, 1);
  assert.equal(lookup.apiCalled, false);
  await f.page.evaluate("document.body.insertAdjacentHTML('beforeend','<p>Timer 123</p>')");
  await f.execute(found, [{ op: "click", selector: "#test" }]);
  assert.equal(await f.page.evaluate("window.clicked"), true);
  found = await find(f);
  await f.page.evaluate(
    "document.querySelector('#test').outerHTML=document.querySelector('#test').outerHTML",
  );
  const changed = await f.execute(found, [{ op: "click", selector: "#test" }]);
  assert.match(changed.recovery.reason, /Target changed/);
  assert.equal(changed.notExecuted, true);
});

browserTest("ambiguous hidden and secret candidates", async (f) => {
  await f.page.setContent(
    "<div hidden><button>A/B test</button></div>" +
      '<button disabled>A/B test</button><button aria-disabled="true">A/B test</button>' +
      '<button id="one">A/B test</button><button id="two">A/B test</button>' +
      '<input type="password" aria-label="A/B test" value="secret">' +
      '<div contenteditable="true">A/B test private-rich-text</div>',
  );
  const lookup = (await find(f)).page.lookup;
  assert.equal(lookup.exactCount, 2);
  assert.equal(lookup.selected, null);
  assert.deepEqual(new Set(lookup.candidates.map((r) => r.selector)), new Set(["#one", "#two"]));
  assert.ok(!JSON.stringify(lookup).includes("secret"));
});

browserTest("truncation and challenges never auto select", async (f) => {
  await f.page.setContent(`<button>A/B test</button>${"<div>x</div>".repeat(12001)}`);
  const lookup = (await find(f)).page.lookup;
  assert.equal(lookup.truncated, true);
  assert.equal(lookup.selected, null);
  await f.page.setContent('<button>A/B test</button><input autocomplete="one-time-code">');
  const found = await find(f);
  assert.equal(found.page.securityChallenge.requiresUser, true);
  assert.equal(found.page.lookup.selected, null);
});

browserTest("only the searching session can use the document revision", async (f) => {
  const found = await find(f, "Apply");
  await assert.rejects(
    f.service.handle({
      ...f.req,
      sid: "other",
      args: {
        action: "execute",
        revision: found.revision,
        steps: [{ op: "click", selector: "button" }],
      },
    }),
    { name: "ValueError" },
  );
  const evaluated = await f.service.handle({
    ...f.req,
    args: {
      action: "evaluate",
      revision: found.revision,
      script: "return document.querySelector('button').textContent",
    },
  });
  assert.equal(evaluated.results, "Apply");
});

test("invalid search parameters", () => {
  for (const query of ["", "!!!", 1, "x".repeat(301)]) {
    assert.throws(() => snapshotOptions({ query }), { name: "ValueError" });
  }
  assert.throws(() => snapshotOptions({ query: "test", role: "script" }), { name: "ValueError" });
});
