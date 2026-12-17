import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateSteps } from "../../integrations/browser-engine/src/executor.mjs";
import {
  SkillStore,
  digest,
  parameters,
  recipe,
} from "../../integrations/browser-engine/src/learned-skills.mjs";
import { browserTest } from "./fixture.mjs";

const FORM = `<html><body>
<button id="start" onclick="document.querySelector('#form').hidden=false">Start</button>
<div id="form" hidden>
  <label>Title <input id="title" aria-label="Title"></label>
  <label>Kind <select id="kind" aria-label="Kind"><option value="a">Alpha</option><option value="b">Beta</option></select></label>
  <label><input id="agree" type="checkbox" aria-label="Agree"> Agree</label>
  <button id="save" onclick="window.saves=(window.saves||0)+1;document.querySelector('#out').innerText=[document.querySelector('#title').value,document.querySelector('#kind').value,document.querySelector('#agree').checked].join('|')">Save</button>
</div>
<p id="out" role="status" aria-label="Result"></p><p id="note">Ready</p>
</body></html>`;

async function form(f) {
  await f.page.setContent(FORM);
  return f.snapshot();
}

const read = (f, steps, extra = {}) =>
  f.service.handle({ ...f.req, ...extra, args: { action: "read", steps } });

browserTest("one batch acts on controls that appear after its own steps", async (f) => {
  const snap = await form(f);
  const done = await f.execute(snap, [
    { op: "find_click", query: "Dismiss banner", optional: true, timeoutMs: 300 },
    { op: "find_click", query: "Start" },
    { op: "find_fill", query: "Title", text: "Spring sale" },
    { op: "find_select", query: "Kind", value: "b" },
    { op: "find_check", query: "Agree", checked: true },
    { op: "find_click", query: "Save" },
    { op: "assert", selector: "#out", text: "Spring sale|b|true" },
  ]);
  const statuses = done.results.map((r) => r.status ?? null);
  assert.equal(statuses[0], "skipped_not_found");
  assert.equal(statuses.at(-1), "verified");
  assert.equal(await f.page.evaluate("window.saves"), 1);
});

browserTest("missing required target stops before later writes", async (f) => {
  const snap = await form(f);
  const stopped = await f.execute(snap, [
    { op: "find_click", query: "Start" },
    { op: "find_fill", query: "No such field", text: "x", timeoutMs: 300 },
    { op: "find_click", query: "Save" },
  ]);
  assert.equal(await f.page.evaluate("window.saves"), undefined);
  assert.ok(!(stopped.results ?? []).map((r) => r.status ?? null).includes("verified"));
});

browserTest("batch limits and field rules", async (f) => {
  const snap = await form(f);
  await assert.rejects(
    f.execute(snap, Array(25).fill({ op: "find_click", query: "Start" })),
    /at most 24/,
  );
  await assert.rejects(
    f.execute(await f.snapshot(), [{ op: "find_fill", query: "Title" }]),
    /provide text/,
  );
  await assert.rejects(
    f.execute(await f.snapshot(), [{ op: "find_click", query: "Start", text: "x" }]),
    /Unsupported navigation step field/,
  );
  assert.equal(await f.page.evaluate("window.saves"), undefined);
});

browserTest("read batch reports each item and keeps the revision", async (f) => {
  const snap = await form(f);
  const result = await read(f, [
    { op: "text", selector: "#note" },
    { op: "assert", selector: "#note", text: "Ready" },
    { op: "assert", selector: "#note", text: "Nope", timeoutMs: 200 },
    { op: "wait", selector: "#form", state: "hidden" },
    { op: "text", selector: "#missing", timeoutMs: 200 },
    { op: "inspect", selector: "#start" },
  ]);
  const rows = result.results;
  assert.equal(result.readOnly, true);
  assert.equal(rows[0].text, "Ready");
  assert.equal(rows[1].status, "verified");
  assert.equal(rows[2].error, "not_met_within_timeout");
  assert.equal(rows[3].status, "reached");
  assert.ok("error" in rows[4]);
  assert.ok("page" in rows[5]);
  await f.execute(snap, [{ op: "find_click", query: "Start" }]);
  assert.equal(await f.page.evaluate(`document.querySelector('#form').hidden`), false);
});

browserTest("read batch is allowed read only and rejects writes", async (f) => {
  await form(f);
  const result = await read(f, [{ op: "text", selector: "#note" }], { readonly: true });
  assert.equal(result.results[0].text, "Ready");
  await assert.rejects(
    read(f, [{ op: "click", selector: "#start" }]),
    /op must be text, inspect, wait or assert/,
  );
  await assert.rejects(read(f, []), /1–16/);
  assert.equal(await f.page.evaluate(`document.querySelector('#form').hidden`), true);
});

const STEPS = [
  { op: "find_click", query: "Start" },
  { op: "find_fill", query: "Title", text: "Spring sale 4,900" },
  { op: "find_select", query: "Kind", value: "b" },
  { op: "find_check", query: "Agree", checked: true },
  { op: "find_click", query: "Save" },
  { op: "assert", selector: "#out", text: "Saved" },
];

test("values are replaced by named slots and supplied on reuse", () => {
  const plan = recipe(STEPS);
  assert.ok(!JSON.stringify(plan).includes("Spring sale"));
  assert.deepEqual(parameters(plan), ["p1", "p2"]);
  const other = STEPS.map((s) => ({ ...s }));
  other[1].text = "Another title";
  assert.equal(digest(plan), digest(recipe(other)));
  assert.deepEqual(recipe(plan), plan);
  const root = mkdtempSync(join(tmpdir(), "round-trips-test-"));
  try {
    const store = new SkillStore(root);
    const results = [...Array(5).fill({ status: "executed" }), { status: "verified" }];
    const ident = store.success("scope", STEPS, results, 10.0);
    assert.equal(ident, digest(plan));
    assert.ok(!readFileSync(store.path).includes(Buffer.from("Spring sale")));
    assert.deepEqual(store.list("scope")[0].params, ["p1", "p2"]);
    assert.throws(() => store.resolve("scope", ident), /needs params exactly for: p1, p2/);
    assert.throws(
      () => store.resolve("scope", ident, { p1: "x", p2: "b", extra: "y" }),
      /needs params/,
    );
    const steps = store.resolve("scope", ident, { p1: "Winter sale", p2: "a" });
    assert.deepEqual(steps[1], { op: "find_fill", query: "Title", text: "Winter sale" });
    assert.deepEqual(steps[2], { op: "find_select", query: "Kind", value: "a" });
    validateSteps(steps);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads uploads and unverified batches are still not learned", () => {
  assert.equal(recipe(STEPS.slice(0, -1)), null);
  assert.equal(recipe([{ op: "find_text", query: "Total" }, STEPS.at(-1)]), null);
  assert.equal(recipe([{ op: "upload", selector: "#f" }, STEPS.at(-1)]), null);
  assert.equal(recipe([{ op: "find_fill", query: "password", text: "x" }, STEPS.at(-1)]), null);
});
