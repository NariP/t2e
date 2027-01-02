import assert from "node:assert/strict";
import { test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { bundleUi } from "../../tests/support/ui.mjs";
import { serviceBundle } from "../src/features/artifacts/author.ts";
const bundle = bundleUi(`
      import { createRoot } from "react-dom/client";
      import { GoogleAccount } from "./features/artifacts/GoogleAccount";
      const root = createRoot(document.getElementById("root"));
      window.mount = bundle => root.render(
        <GoogleAccount item={{ id: bundle.manifest.packageId, bundle }} organization="work" />
      );
    `);

test("Gmail lists read actions and declares send and trash with distinct operations", () => {
  const path = "/gmail/v1/users/me/messages";
  assert.deepEqual(gmailBundle().manifest.actions, [
    { id: "unread", title: "Unread mail", operation: "read", path },
    { id: "important", title: "Important unread mail", operation: "read", path },
    { id: "send", title: "Send mail", operation: "create", path: `${path}/send` },
    { id: "delete", title: "Delete mail", operation: "delete", path },
  ]);
});

for (const [connector, edit, label, read, readLabel] of [
  [calendarBundle, "calendarEdit", "일정 보기와 편집", "calendarRead", "일정 보기"],
  [gmailBundle, "gmailEdit", "메일 보기·발송·삭제", "gmail", "메일 보기만"],
] as const) {
  test(`Google account defaults to ${edit} and can request ${read} instead`, async (t) => {
    const requested: string[] = [];
    const view = mountDesktop(await bundle, {
      async invoke(command: string, args: { service: string }) {
        if (command === "google_receipts") return [];
        if (command === "google_authorize") {
          requested.push(args.service);
          throw Error("Cancelled test sign-in");
        }
        throw Error(command);
      },
    });
    t.after(() => view.close());
    const { doc, click, find } = view;
    doc.documentElement.lang = "ko";
    doc.defaultView.mount(connector());
    await view.button("Google로 로그인");
    const trigger = doc.querySelector('[role="combobox"]');
    assert.ok(trigger);
    assert.equal(trigger.textContent, label);
    await click("Google로 로그인");
    assert.deepEqual(requested, [edit]);
    await view.button("Google로 로그인");
    trigger.click();
    const option = await find(
      () => [...doc.querySelectorAll('[role="option"]')].find((el) => el.textContent === readLabel),
      readLabel,
    );
    option.dispatchEvent(
      new doc.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await find(() => trigger.textContent === readLabel, readLabel);
    await click("Google로 로그인");
    assert.deepEqual(requested, [edit, read]);
  });
}

function gmailBundle() {
  return serviceBundle("google-gmail");
}
function calendarBundle() {
  return serviceBundle("google-calendar");
}
test("mail and schedule use service manifests", () => {
  for (const bundle of [gmailBundle(), calendarBundle()]) {
    assert.equal(bundle.manifest.service, bundle.manifest.packageId);
    assert.equal(bundle.manifest.provider, undefined);
  }
});
