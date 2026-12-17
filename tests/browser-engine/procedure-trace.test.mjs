import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  routeTemplate,
  semanticStep,
} from "../../integrations/browser-engine/src/procedure-trace.mjs";
import { HTML, browserTest } from "./fixture.mjs";

test("pages are kept as route templates without IDs or query values", () => {
  assert.equal(
    routeTemplate(
      "https://adsmanager.facebook.com/adsmanager/manage/adsets/edit/standalone?act=100000000000001&selected_adset_ids=900000000000005550,900000000000005551",
    ),
    "adsmanager.facebook.com/adsmanager/manage/adsets/edit/standalone?act&selected_adset_ids",
  );
  assert.equal(
    routeTemplate("https://example.com/items/1234567/edit"),
    "example.com/items/:id/edit",
  );
  assert.equal(routeTemplate("file:///tmp/x"), null);
});

test("steps keep what was acted on, never the values", () => {
  assert.deepEqual(
    semanticStep(
      { op: "fill", selector: "#x", text: "비밀 아님 그래도 값" },
      { role: "textbox", name: "Name", unique: true },
    ),
    { op: "find_fill", query: "Name", role: "textbox", input: "text" },
  );
  assert.deepEqual(
    semanticStep({ op: "click_point", x: 1, y: 2 }, { role: "button", name: "Save", unique: true }),
    { op: "find_click", query: "Save", role: "button" },
  );
  assert.equal(
    semanticStep({ op: "click", selector: "#a" }, { role: "button", name: "Save", unique: false }),
    null,
  );
  assert.equal(semanticStep({ op: "choose_files", selector: "#f" }, null), null);
  assert.equal(semanticStep({ op: "wait", selector: "#a" }, null), undefined);
  assert.deepEqual(semanticStep({ op: "select_rows", names: ["광고 A"] }, null), {
    op: "select_rows",
    input: "rows",
  });
});

browserTest(
  "the same procedure in a second run is proposed once, whatever ops were used",
  async (f) => {
    Object.assign(f.req, { browserSkillsRoot: join(f.dir, "skills"), org: "hobby" });
    await f.page.setContent(HTML);
    let batch = 0;
    const run = async (steps) => {
      const snap = await f.snapshot();
      return f.service.handle({
        ...f.req,
        args: { action: "execute", revision: snap.revision, steps, learningBatchId: String(batch) },
      });
    };
    const flush = async () => {
      const r = await f.service.handle({
        browserSkillsRoot: f.req.browserSkillsRoot,
        org: f.req.org,
        sid: f.req.sid,
        args: { action: "learning_flush", learningBatchId: String(batch), runStatus: "completed" },
      });
      batch += 1;
      return r;
    };
    await run([
      { op: "fill", selector: "input[aria-label=Name]", text: "first secret value" },
      { op: "click", selector: "button" },
    ]);
    assert.deepEqual((await flush()).procedures, []);
    await run([
      { op: "find_fill", query: "Name", text: "second value" },
      { op: "find_click", query: "Apply" },
    ]);
    const second = await flush();
    assert.equal(second.procedures.length, 1);
    const [proposal] = second.procedures;
    assert.equal(proposal.runs, 2);
    assert.deepEqual(proposal.phases[0].steps, [
      { op: "find_fill", query: "Name", role: "textbox", input: "text" },
      { op: "find_click", query: "Apply", role: "button" },
    ]);
    assert.ok(
      !JSON.stringify(proposal).includes("secret") &&
        !JSON.stringify(proposal).includes("second value"),
    );
    await run([
      { op: "find_fill", query: "Name", text: "x" },
      { op: "find_click", query: "Apply" },
    ]);
    assert.deepEqual((await flush()).procedures, []);
  },
);
