import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserTest } from "./fixture.mjs";

const review = (extra = "") => `<html><body>
  <button id="open">Review changes</button>
  <div role="dialog" aria-label="Review">
    <h2>Ready to go live</h2>
    <label><input type="checkbox" checked aria-label="Spring sale">Spring sale</label>
    <label><input type="checkbox" aria-label="Old draft">Old draft</label>
    <textarea aria-label="Message">Half price today</textarea>
    <p id="note">Budget 50</p>${extra}
    <button id="go" onclick="window.count=(window.count||0)+1;document.querySelector('#list').textContent='Spring sale Active'">Publish (1)</button>
  </div><p id="list"></p></body></html>`;

async function open(f, html = review()) {
  await f.page.unroute("http://fixture.test/**");
  await f.page.route("http://fixture.test/**", (route) =>
    route.fulfill({ body: html, contentType: "text/html" }),
  );
  await f.page.reload();
  f.req.publicationRoot = mkdtempSync(join(tmpdir(), "publications-"));
  return f.snapshot();
}
const publish = (f, snap, args = {}) =>
  f.service.handle({
    ...f.req,
    args: {
      action: "publish",
      revision: snap.revision,
      selector: "#go",
      expectedText: ["Spring sale", "Half price today", "Budget 50"],
      selectedCount: 1,
      ...args,
    },
  });
const status = (f, args) =>
  f.service.handle({ ...f.req, args: { action: "publication_status", ...args } });
const clicks = (f) => f.page.evaluate("window.count || 0");

browserTest(
  "any site publishes once when the reviewed content matches, then waits for evidence",
  async (f, t) => {
    const snap = await open(f);
    t.after(() => rmSync(f.req.publicationRoot, { recursive: true, force: true }));
    const result = await publish(f, snap);
    assert.equal(result.results[0].state, "attempted_unverified");
    assert.equal(result.results[0].published, false);
    assert.equal(await clicks(f), 1);
    await assert.rejects(publish(f, await f.snapshot()), /already.*attempt/i);
    assert.equal(await clicks(f), 1);
    const missing = await status(f, { expectedText: ["Spring sale Paused"], scope: "#list" });
    assert.equal(missing.confirmed, false);
    const seen = await status(f, {
      expectedText: ["Spring sale", "Half price today", "Budget 50"],
      evidence: ["Spring sale Active"],
      scope: "#list",
    });
    assert.equal(seen.confirmed, true);
    await publish(f, await f.snapshot());
    assert.equal(await clicks(f), 2);
  },
);

browserTest("a mismatch in content, selection or count never clicks", async (f, t) => {
  const snap = await open(f);
  t.after(() => rmSync(f.req.publicationRoot, { recursive: true, force: true }));
  for (const [args, reason] of [
    [{ expectedText: ["Summer sale"] }, /Summer sale/],
    [{ expectedText: ["Budget 5"] }, /Budget 5/],
    [{ expectedText: ["sale"], selectedCount: 3 }, /1 selected/],
    [{ selectedCount: 2 }, /1 selected/],
    [{ selectedCount: undefined }, /selectedCount/],
    [{ expectedText: [] }, /expectedText/],
  ]) {
    const fresh = await f.snapshot();
    await assert.rejects(publish(f, fresh, args), reason);
  }
  assert.ok(snap.revision);
  assert.equal(await clicks(f), 0);
  assert.deepEqual(
    readdirSync(f.req.publicationRoot).filter((n) => n.endsWith(".json")),
    [],
  );
});

browserTest("content that changes at the moment of the click is not published", async (f, t) => {
  const moving = `<script>addEventListener("pointerdown",()=>{document.querySelector("#note").textContent="Budget 500"},true)</script>`;
  const snap = await open(f, review(moving));
  t.after(() => rmSync(f.req.publicationRoot, { recursive: true, force: true }));
  await assert.rejects(publish(f, snap), /changed/i);
  assert.equal(await clicks(f), 0);
  await assert.rejects(publish(f, await f.snapshot()), /Not shown next to this button: Budget 50/);
});

browserTest("ordinary steps cannot press a final button, but can open a review", async (f, t) => {
  await open(f);
  t.after(() => rmSync(f.req.publicationRoot, { recursive: true, force: true }));
  await assert.rejects(
    f.execute(await f.snapshot(), [{ op: "click", selector: "#go" }]),
    /Use publish/,
  );
  assert.equal(await clicks(f), 0);
  await f.execute(await f.snapshot(), [{ op: "click", selector: "#open" }]);
});

test("the engine ships no site address, label or table rule", () => {
  const folder = fileURLToPath(new URL("../../integrations/browser-engine/", import.meta.url));
  assert.ok(!readdirSync(folder).includes("knowledge"));
  for (const name of readdirSync(join(folder, "src"))) {
    const text = readFileSync(join(folder, "src", name), "utf8");
    assert.doesNotMatch(text, /https?:\/\/(?!127\.0\.0\.1|localhost)[a-z0-9-]+\.[a-z]/i, name);
    assert.doesNotMatch(text, /\b(?:ads?manager|campaign|adset|facebook|instagram)\b/i, name);
  }
});

for (const [index, unit] of ["건", "개", ""].entries()) {
  browserTest(
    `A reviewed button with a count suffix of ${unit ? "a Korean unit" : "no unit"} ${index}`,
    async (f, t) => {
      const snap = await open(f, review().replace("Publish (1)", `Publish (1${unit})`));
      t.after(() => rmSync(f.req.publicationRoot, { recursive: true, force: true }));
      const result = await publish(f, snap, { selectedCount: 1 });
      assert.equal(result.results[0].state, "attempted_unverified");
      assert.equal(await clicks(f), 1);
    },
  );
}
