import assert from "node:assert/strict";
import { join } from "node:path";
import { ValueError } from "../../integrations/browser-engine/src/runtime.mjs";
import { WorkTabs } from "../../integrations/browser-engine/src/work-tabs.mjs";
import { HTML, browserTest } from "./fixture.mjs";

browserTest("duplicate open reuses tab and restart keeps limit", async (f) => {
  Object.assign(f.req, { org: "hobby", workTabsRoot: join(f.dir, "tabs") });
  await f.context.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: HTML, contentType: "text/html" }),
  );
  const openTab = (url, args = {}) =>
    f.service.handle({ ...f.req, args: { action: "open", url, ...args } });
  const original = f.target;
  await f.page.locator("input").first().fill("unsaved user text");
  const reused = await openTab("http://fixture.test/");
  assert.equal(reused.targetId, original);
  assert.equal(await f.page.locator("input").first().inputValue(), "unsaved user text");
  const first = await openTab("http://fixture.test/job-1");
  const again = await openTab("http://fixture.test/job-1");
  assert.equal(first.targetId, again.targetId);
  assert.equal(f.context.pages().length, 2);
  await assert.rejects(openTab("http://fixture.test/job-2"), {
    name: "ValueError",
    message: /already has work tabs/,
  });
  for (const number of [2, 3]) {
    await openTab(`http://fixture.test/job-${number}`, {
      newTab: true,
      reason: "Independent task fixture",
    });
  }
  f.service.workTabs = new WorkTabs();
  await assert.rejects(
    openTab("http://fixture.test/job-4", { newTab: true, reason: "Would exceed limit" }),
    { name: "ValueError", message: /3 work tabs/ },
  );
  assert.equal(f.context.pages().length, 4);
  assert.equal(f.page.isClosed(), false);
  console.log("TAB_REUSE: duplicate=0 additional tabs; maximum=3 work tabs; user tab preserved");
});

browserTest("finished owned tab closes but existing user tab is kept", async (f) => {
  Object.assign(f.req, { org: "hobby", workTabsRoot: join(f.dir, "tabs") });
  const snap = await f.snapshot();
  const kept = await f.service.handle({
    ...f.req,
    args: { action: "finish_tab", tabId: f.target, revision: snap.revision },
  });
  assert.equal(kept.keptUserTab, true);
  await f.context.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: HTML, contentType: "text/html" }),
  );
  const opened = await f.service.handle({
    ...f.req,
    args: { action: "open", url: "http://fixture.test/completed" },
  });
  const closed = await f.service.handle({
    ...f.req,
    args: { action: "finish_tab", tabId: opened.targetId, revision: opened.revision },
  });
  assert.equal(closed.closed, true);
  assert.equal(f.context.pages().length, 1);
  assert.equal(f.page.isClosed(), false);
});

browserTest("a new tab the browser is slow to hand over is still opened", async (f, t) => {
  Object.assign(f.req, { org: "hobby", workTabsRoot: join(f.dir, "tabs") });
  await f.context.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: HTML, contentType: "text/html" }),
  );
  const attach = f.service.pageFor.bind(f.service);
  let missed = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.service.pageFor = async (...args) => {
    if (missed === 100) {
      t.mock.timers.reset();
      return attach(...args);
    }
    missed += 1;
    setImmediate(() => t.mock.timers.tick(50));
    throw new ValueError("Selected tab closed; inspect tabs or explicitly reopen");
  };
  await f.service.handle({
    ...f.req,
    args: { action: "open", url: "http://fixture.test/slow" },
  });
  assert.equal(missed, 100);
  const page = f.context.pages().find((p) => p.url() === "http://fixture.test/slow");
  assert.ok(page, "the slow tab was opened at its address");
});
