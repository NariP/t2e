import assert from "node:assert/strict";
import { publicationStatus } from "../../integrations/browser-engine/src/publication.mjs";
import { browserTest } from "./fixture.mjs";

function table(names) {
  const rows = names.map((name, i) => {
    const ident = String(900000000000002550n + BigInt(i));
    const cell = (field, body) =>
      `<span style="display:contents" data-surface="/am/table/table_row:${ident}unit/table_cell:${field}">${body}</span>`;
    return `<div role="presentation">${cell("row_selector", `<div><input id="select${i}" type="checkbox" aria-label=""></div>`)}${cell(
      "forObjectType(toggle,ADGROUP)",
      `<button role="switch" id="toggle${i}" onclick="window.toggled=true">On</button>`,
    )}${cell(
      "forObjectType(name,ADGROUP)",
      `<div data-tooltip-content="${name}"><span>${name}</span></div>`,
    )}${cell("delivery", "<div>Active</div>")}${cell("budget", "<div>₩4,000</div>")}</div>`;
  });
  return `<div role="table">${rows.join("")}</div>`;
}

async function loadTable(f, names) {
  await f.page.route("https://adsmanager.facebook.com/**", (r) =>
    r.fulfill({ body: table(names), contentType: "text/html; charset=utf-8" }),
  );
  await f.page.goto("https://adsmanager.facebook.com/adsmanager/manage/ads?act=100000000000001");
}

browserTest("four exact rows select without touching delivery toggles", async (f) => {
  const names = ["D 넷째소재", "F 여섯째소재", "B 2번째소재", "A 첫째소재"];
  await loadTable(f, names);
  const snap = await f.snapshot();
  assert.deepEqual(
    snap.page.tableRows.map((r) => r.name),
    names,
  );
  const steps = snap.page.tableRows.map((r) => ({
    op: "check",
    selector: r.selection.selector,
    checked: true,
  }));
  await f.execute(snap, steps);
  assert.equal(await f.page.locator("input:checked").count(), 4);
  assert.equal(await f.page.evaluate("window.toggled"), undefined);
  const found = await f.service.handle({
    ...f.req,
    args: { action: "find", query: names[1], role: "checkbox", tabId: f.target },
  });
  assert.notEqual(found.page.lookup.selected ?? null, null);
  assert.equal(found.page.controls[0].item.id, "900000000000002551");
});

browserTest("recycled identity and ambiguous duplicate are not verified", async (f) => {
  await loadTable(f, ["Same"]);
  let snap = await f.snapshot();
  let selector = snap.page.tableRows[0].selection.selector;
  await f.page
    .locator("[data-surface]")
    .evaluateAll((els) =>
      els.map((e) =>
        e.setAttribute(
          "data-surface",
          e.getAttribute("data-surface").replace("900000000000002550", "900000000000002999"),
        ),
      ),
    );
  await assert.rejects(f.execute(snap, [{ op: "check", selector, checked: true }]), /changed/);
  await f.page.setContent(table(["Same"]));
  snap = await f.snapshot();
  selector = snap.page.tableRows[0].selection.selector;
  await f.page.locator("[data-surface]").evaluateAll((els) => {
    const name = els.find((e) => e.getAttribute("data-surface").includes("forObjectType(name,"));
    name.after(name.cloneNode(true));
  });
  await assert.rejects(f.execute(snap, [{ op: "check", selector, checked: true }]), /changed/);
  await f.page.setContent(table(["Same"]));
  const args = { expectedItems: [{ type: "ad", id: "900000000000002550", name: "Same" }] };
  assert.equal((await publicationStatus(f.page, args)).published, true);
  await f.page.locator("[role=table]").evaluate((e) => e.after(e.cloneNode(true)));
  assert.equal((await publicationStatus(f.page, args)).published, false);
});
