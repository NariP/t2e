import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleModule, mountModule } from "../../tests/support/ui.mjs";

const bundle = bundleModule(`
  import { SoulChangeNoticeBanner, normalizeSoulChangeNotice } from "./components/bot-settings";
  window.mod = { SoulChangeNoticeBanner, normalizeSoulChangeNotice };
`);

test("SoulChangeNoticeBanner shows before_rev -> after_rev, diff_summary, and actions", async (t) => {
  const { mod, window } = mountModule(t, await bundle);
  const notice = mod.normalizeSoulChangeNotice({
    id: "sc-1",
    before_rev: 2,
    after_rev: 3,
    diff_summary: "Added release checklist verification step",
    acknowledged: false,
  });
  assert.ok(notice);
  assert.equal(notice.beforeRev, 2);
  assert.equal(notice.afterRev, 3);
  assert.equal(mod.normalizeSoulChangeNotice({ id: "sc-2", acknowledged: true }), null);

  const events: string[] = [];
  const rootEl = window.document.getElementById("root")!;
  mod.renderInto(rootEl, mod.SoulChangeNoticeBanner, {
    notice,
    onViewDiff: () => events.push("view"),
    onAcknowledge: () => events.push("ack"),
  });
  const text = rootEl.textContent ?? "";
  assert.match(text, /봇이 SOUL을 수정했습니다/);
  assert.match(text, /v2 → v3/);
  assert.match(text, /Added release checklist verification step/);

  const buttons = [...rootEl.querySelectorAll("button")];
  buttons.find((b) => b.textContent?.includes("변경 보기"))?.click();
  buttons.find((b) => b.textContent?.includes("확인"))?.click();
  assert.deepEqual(events, ["view", "ack"]);
});
