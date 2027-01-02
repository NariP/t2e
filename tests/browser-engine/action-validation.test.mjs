import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publishOnce } from "../../integrations/browser-engine/src/publication.mjs";
import { HTML, browserTest, debugEndpoint, patchLimit } from "./fixture.mjs";

const call = (f, args) => f.service.handle({ ...f.req, args });
const click = (f, snap, selector) => f.execute(snap, [{ op: "click", selector }]);
const review = (extra = "", label = "게시", script = "") => `
<form onsubmit="return false"><div id="clock">12:01:01</div>
<div id="amount">Budget 50</div>
<label data-id="42"><input type="checkbox" checked>Alpha 42</label>
${extra}
<button id="go" onclick="window.sent=(window.sent||0)+1">${label}</button>
</form><script>${script}</script>`;
const expectedText = ["Alpha 42", "Budget 50"];
const publish = (f, snap, options = {}) =>
  call(f, {
    action: "publish",
    selector: "#go",
    revision: snap.revision,
    expectedText,
    selectedCount: 1,
    ...options,
  });
const count = (f) => f.page.evaluate(() => window.sent || 0);
const setup = async (f, html) => {
  f.req.publicationRoot = join(f.dir, "attempts");
  await f.page.setContent(html);
  return f.snapshot();
};
const fixtureTabs = (f) =>
  f.context.route("http://fixture.test/**", (r) =>
    r.fulfill({ body: HTML, contentType: "text/html" }),
  );

browserTest("first attempt: navigate without revision", async (f) => {
  const result = await call(f, {
    action: "navigate",
    tabId: f.target,
    url: "http://fixture.test/next",
  });
  assert.equal(result.results[0].status, "navigated");
  assert.equal(f.page.url(), "http://fixture.test/next");
});
for (const action of ["finish_tab", "close"]) {
  browserTest(`first attempt: ${action} on an owned tab without revision`, async (f) => {
    await fixtureTabs(f);
    const opened = await call(f, { action: "open", url: "http://fixture.test/owned" });
    assert.equal((await call(f, { action, tabId: opened.targetId })).closed, true);
    assert.equal(f.page.isClosed(), false);
  });
}
browserTest("first attempt: evaluate on a compact observation despite a clock", async (f) => {
  const snap = await call(f, { action: "snapshot", tabId: f.target, scope: "body" });
  await f.page.locator("#result").evaluate((e) => {
    e.textContent = "12:01:02";
  });
  const result = await call(f, {
    action: "evaluate",
    revision: snap.revision,
    script: "return document.querySelector('#result').textContent",
  });
  assert.equal(result.results, "12:01:02");
});
browserTest("first attempt: execute beside a changing clock", async (f) => {
  const snap = await setup(
    f,
    '<div><span id="clock">12:01:01</span><button onclick="window.sent=1">Edit</button></div>',
  );
  await f.page.locator("#clock").evaluate((e) => {
    e.textContent = "12:01:02";
  });
  await click(f, snap, "button");
  assert.equal(await count(f), 1);
});
for (const [role, label] of [
  ["tab", "게시"],
  ["menuitem", "Post"],
  ["link", "게시"],
]) {
  browserTest(`first attempt: ${role} navigation`, async (f) => {
    const snap = await setup(f, `<a role="${role}" href="#next">${label}</a>`);
    await click(f, snap, "a");
    assert.equal(new URL(f.page.url()).hash, "#next");
  });
}
for (const [name, html, args] of [
  [
    "clock at click",
    review(
      "",
      "게시",
      "addEventListener('pointerdown',()=>document.querySelector('#clock').textContent='12:01:02')",
    ),
    {},
  ],
  [
    "mixed master",
    review('<input type="checkbox" aria-label="Select all" aria-checked="mixed">'),
    {},
  ],
  [
    "virtual list button count",
    review('<div role="grid" aria-rowcount="800"><div role="row">Row</div></div>', "게시 (3)"),
    { selectedCount: 3 },
  ],
  [
    "virtual list verified through end",
    review('<div role="grid" aria-rowcount="800"><div role="row">Row</div></div>'),
    { selectedCount: 3, reviewedToEnd: true },
  ],
  ["unrelated checkbox outside form", `${review()}<input type="checkbox" checked>`, {}],
]) {
  browserTest(`first attempt: ${name}`, async (f) => {
    const snap = await setup(f, html);
    await publish(f, snap, args);
    assert.equal(await count(f), 1);
  });
}

browserTest("dirty input requires confirmation and only the owner can discard it", async (f) => {
  await fixtureTabs(f);
  const opened = await call(f, { action: "open", url: "http://fixture.test/owned" });
  const tabId = opened.targetId;
  const page = f.context.pages().find((p) => p.url().endsWith("/owned"));
  await page.locator("input").first().fill("unfinished");
  for (const action of ["close", "finish_tab", "navigate"]) {
    const args = { action, tabId, url: "http://fixture.test/next" };
    await assert.rejects(call(f, args), /unsaved.*discardChanges/i);
    await assert.rejects(
      f.service.handle({ ...f.req, sid: "other", args: { ...args, discardChanges: true } }),
      /conversation/i,
    );
    await assert.rejects(f.service.handle({ ...f.req, readonly: true, args }), /Read-only/);
    assert.equal(await page.locator("input").first().inputValue(), "unfinished");
  }
  assert.equal((await call(f, { action: "close", tabId, discardChanges: true })).closed, true);
  assert.equal((await call(f, { action: "finish_tab", tabId: f.target })).keptUserTab, true);
  await assert.rejects(call(f, { action: "close", tabId: f.target }), /user tab/i);
});
browserTest("leaving a page ignores search text but keeps protecting real edits", async (f) => {
  await setup(
    f,
    `<form role="search"><input id="q"></form><input type="search" id="s"><input id="fixed" readonly>
    <div style="display:none"><input id="hidden"></div><input id="name">`,
  );
  await f.page.evaluate(() => {
    for (const id of ["q", "s", "fixed", "hidden"]) document.getElementById(id).value = "shoes";
  });
  const args = { action: "navigate", tabId: f.target, url: "http://fixture.test/next" };
  await f.page.locator("#name").fill("draft");
  await assert.rejects(call(f, args), /unsaved/i);
  await f.page.locator("#name").fill("");
  await call(f, args);
  assert.match(f.page.url(), /next$/);
});
browserTest(
  "a covered button was not pressed and can be published after it is clear",
  async (f) => {
    const snap = await setup(
      f,
      `${review()}<div id="cover" style="position:fixed;inset:0;z-index:9"></div>`,
    );
    await patchLimit("PUBLISH_CLICK_MS", 300, () =>
      assert.rejects(publish(f, snap), /nothing was clicked/i),
    );
    assert.equal(await count(f), 0);
    await f.page.locator("#cover").evaluate((e) => e.remove());
    await publish(f, await f.snapshot());
    assert.equal(await count(f), 1);
  },
);
browserTest(
  "stable label on a recycled row returns the new observation without clicking",
  async (f) => {
    const snap = await setup(
      f,
      '<li data-id="1">Entry<button onclick="window.sent=1">Edit</button></li>',
    );
    await f.page.locator("li").evaluate((e) => {
      e.dataset.id = "2";
    });
    const result = await click(f, snap, "button");
    assert.equal(result.notExecuted, true);
    assert.notEqual(result.revision, snap.revision);
    assert.ok(result.page.controls.length);
    assert.match(result.recovery.next, /execute/);
    assert.equal(await count(f), 0);
  },
);
browserTest(
  "publish reports visible mismatches and rejects replacing a selected item at click",
  async (f) => {
    const extra = '<label data-id="43"><input type="checkbox">Alpha 43</label>';
    const snap = await setup(
      f,
      review(
        extra,
        "게시",
        "addEventListener('pointerdown',()=>document.querySelectorAll('input').forEach(e=>e.checked=!e.checked))",
      ),
    );
    await assert.rejects(
      publish(f, snap, { expectedText: ["Budget 500"] }),
      /Budget 50\b.*snapshot/i,
    );
    await assert.rejects(
      publish(f, await f.snapshot(), { expectedText: ["Alpha 44"] }),
      /Alpha 44/,
    );
    await assert.rejects(publish(f, await f.snapshot()), /changed/i);
    assert.equal(await count(f), 0);
  },
);
browserTest("only positive evidence of non-publication releases an unknown attempt", async (f) => {
  const snap = await setup(f, `${review()}<section id="result">Alpha 42 Pending</section>`);
  await publish(f, snap);
  const args = {
    action: "publication_status",
    expectedText,
    scope: "#result",
    failureEvidence: ["Alpha 42", "Not published"],
  };
  assert.equal((await call(f, args)).retryAllowed, false);
  await assert.rejects(publish(f, await f.snapshot()), /already.*attempt/i);
  await f.page.locator("#result").evaluate((e) => {
    e.innerHTML = "<div>Alpha 42</div><div>Alpha 43 Not published</div>";
  });
  assert.equal((await call(f, args)).retryAllowed, false);
  await f.page.locator("#result").evaluate((e) => {
    e.textContent = "Alpha 42 Not published";
  });
  assert.equal((await call(f, args)).retryAllowed, true);
  await publish(f, await f.snapshot());
  assert.equal(await count(f), 2);
});

const listReview = `<form onsubmit="return false">
<div role="grid" aria-rowcount="30" style="height:100px;overflow:auto">
<div style="position:relative;height:600px"></div></div>
<button id="go">Publish (30)</button></form>
<script>
const grid=document.querySelector('[role=grid]');
const selected=new Set(Array.from({length:30},(_,i)=>i+1));
const button=document.querySelector('#go');
window.visited=new Set();
function render(){
 const start=Math.floor(grid.scrollTop/20);
 grid.firstElementChild.replaceChildren();
 for(let n=start+1;n<=Math.min(start+5,30);n++){
   window.visited.add(n);
   const row=document.createElement('label');
   row.setAttribute('role','row');
   row.dataset.id=n;
   row.style='position:absolute;top:'+(n-1)*20+'px;height:20px';
   row.innerHTML='<input type=checkbox>Draft '+n;
   const box=row.firstChild;
   box.checked=selected.has(n);
   box.onchange=()=>{
     if(box.checked)selected.add(n);else selected.delete(n);
     button.textContent='Publish ('+selected.size+')';
   };
   grid.firstElementChild.append(row);
 }
}
grid.onscroll=render;
render();
button.onclick=()=>{window.published=Array.from(selected);};
</script>`;
browserTest("first attempt: scroll 30 virtual rows and publish only three", async (f) => {
  const snap = await setup(f, listReview);
  await publish(f, snap, { expectedText: ["Draft 2", "Draft 17", "Draft 30"], selectedCount: 3 });
  assert.equal(await f.page.evaluate(() => window.visited.size), 30);
  assert.deepEqual(await f.page.evaluate(() => window.published), [2, 17, 30]);
});

browserTest(
  "first attempt: concurrent conversations edit and publish their own drafts",
  async (f) => {
    const html = `<form onsubmit="return false"><label data-id="1"><input type="checkbox" checked>First</label>
  <label data-id="2"><input type="checkbox" checked>Second</label>
  <div style="height:30px" id="other"></div><button id="go" onclick="window.published=Array.from(document.querySelectorAll('input:checked'),e=>e.parentElement.innerText)">Publish</button>
  </form><script>
  addEventListener('storage',e=>document.querySelector('#other').textContent=e.newValue);
  addEventListener('pointerdown',()=>document.querySelector('#other').textContent='Saved '+(window.saves=(window.saves||0)+1));
  </script>`;
    await f.context.route("http://fixture.test/second", (r) =>
      r.fulfill({ body: html, contentType: "text/html" }),
    );
    const a = await setup(f, html);
    const second = { ...f.req, sid: "two" };
    const opened = await f.service.handle({
      ...second,
      args: { action: "open", url: "http://fixture.test/second" },
    });
    const other = f.context.pages().find((p) => p.url().endsWith("/second"));
    const b = await f.snapshot("two", opened.targetId);
    const send = async (page, req, snap, index, name) => {
      await page.evaluate(
        ({ index, name }) => {
          document.querySelectorAll("label")[index].lastChild.data = name;
          localStorage.setItem(name, name);
        },
        { index, name },
      );
      return publish({ service: f.service, req }, snap, { expectedText: [name] });
    };
    await Promise.all([
      send(f.page, f.req, a, 0, "Edited first"),
      send(other, second, b, 1, "Edited second"),
    ]);
    assert.deepEqual(await f.page.evaluate(() => window.published), ["Edited first"]);
    assert.deepEqual(await other.evaluate(() => window.published), ["Edited second"]);
  },
);
browserTest("unseparable selections ask once with the unexpected item and no click", async (f) => {
  const snap = await setup(
    f,
    review('<label><input disabled checked type="checkbox">Other draft</label>'),
  );
  await assert.rejects(publish(f, snap), /Other draft.*ask.*snapshot/i);
  assert.equal(await count(f), 0);
});
browserTest("same name cannot authorize a different row or an amount from that row", async (f) => {
  const snap = await setup(
    f,
    review('<label data-id="43"><input type="checkbox">Alpha 43 Budget 500</label>'),
  );
  await assert.rejects(publish(f, snap, { expectedText: ["Alpha 42", "Budget 500"] }), /Budget/);
  const duplicate = await setup(
    f,
    review('<label data-id="43"><input type="checkbox">Alpha 42</label>'),
  );
  await assert.rejects(publish(f, duplicate), /same name|ambiguous/i);
  assert.equal(await count(f), 0);
});

browserTest(
  "same visible label with a different item ID since the snapshot is blocked",
  async (f) => {
    const snap = await setup(f, review());
    await f.page.locator("label").evaluate((row) => {
      row.dataset.id = "43";
    });
    await assert.rejects(publish(f, snap), /ID.*snapshot/i);
    assert.equal(await count(f), 0);
  },
);
browserTest(
  "stale failure or evidence about a different item cannot authorize a retry",
  async (f) => {
    const snap = await setup(f, `${review()}<section id="result">Alpha 42 Not published</section>`);
    await publish(f, snap);
    const args = {
      action: "publication_status",
      expectedText,
      scope: "#result",
      failureEvidence: ["Alpha 42", "Not published"],
    };
    assert.equal((await call(f, args)).retryAllowed, false);
    await f.page.locator("#result").evaluate((e) => {
      e.textContent = "Alpha 43 Budget 50 Not published";
    });
    assert.equal(
      (await call(f, { ...args, failureEvidence: ["Budget 50", "Not published"] })).retryAllowed,
      false,
    );
    await assert.rejects(publish(f, await f.snapshot()), /already.*attempt/i);
    assert.equal(await count(f), 1);
  },
);

test("only the final click queues by profile and origin", async (t) => {
  const publicationRoot = mkdtempSync(join(tmpdir(), "clicks-"));
  t.after(() => rmSync(publicationRoot, { recursive: true, force: true }));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const reviewed = Promise.withResolvers();
  const clicks = [];
  const send = (sid, origin, profile = "one") => {
    const fence = { identities: [sid], arm: () => "", result: () => ({ clicked: true }) };
    const guard = {
      evaluate: async () => false,
      evaluateHandle: async () => ({
        evaluate: async (fn) => fn(fence),
        dispose: async () => {},
      }),
    };
    const button = {
      scrollIntoViewIfNeeded: async () => {
        if (sid === "second") reviewed.resolve();
      },
      click: async () => {
        clicks.push(sid);
        if (sid === "first") {
          entered.resolve();
          await release.promise;
        }
      },
    };
    return publishOnce(
      { url: () => origin },
      button,
      { expectedText: [sid] },
      { publicationRoot, sid, skillContextId: profile, browserContextId: "default" },
      guard,
    );
  };
  const origin = "http://fixture.test";
  const a = send("first", origin);
  await entered.promise;
  const b = send("second", origin);
  try {
    await reviewed.promise;
    await send("another site", "http://second.test");
    await send("another profile", origin, "two");
    assert.deepEqual(clicks, ["first", "another site", "another profile"]);
  } finally {
    release.resolve();
    await Promise.all([a, b]);
  }
  assert.equal(clicks.at(-1), "second");
});

test("fixture waits for both parts of the temporary debugging endpoint", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "temporary-endpoint-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const file = join(dir, "DevToolsActivePort");
  let found = null;
  const endpoint = debugEndpoint(dir).then((value) => {
    found = value;
  });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const nextCheck = async () => {
    await settled();
    t.mock.timers.runAll();
    await settled();
  };
  await nextCheck();
  assert.equal(found, null);
  writeFileSync(file, "12345");
  await nextCheck();
  assert.equal(found, null);
  writeFileSync(file, "12345\n/devtools/browser/test");
  await nextCheck();
  assert.deepEqual(found, ["12345", "/devtools/browser/test"]);
  await endpoint;
});
