import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installDirect } from "./addon-helpers.mjs";
import { browserApp, go, layout, openBrowser, plain, shownTab } from "./browser-helpers.mjs";

async function billingAddon() {
  const read = async (path) => JSON.parse(await readFile(join("addons/billing-console", path)));
  return {
    manifest: await read("artifact.json"),
    files: { "panels/balance.json": await read("panels/balance.json") },
  };
}

test("F10-04 the usage page reads the selected amount from this organization's open in-app browser tab only when asked, saves it on request, and an empty or refused read shows a plain message (page reader stood in at the billing_selection boundary)", async (t) => {
  const sent = [];
  let reply = () => null;
  const { app } = await browserApp(t, "personal", {
    billing_selection: (args) => {
      sent.push(plain(args));
      return reply();
    },
  });
  await installDirect(app, await billingAddon(), "local:/synthetic/billing-console-reviewed");
  const view = await app.restart();
  layout(view);
  const url = "https://billing.example.invalid/overview";
  await go(view, await openBrowser(view, "Personal"), url);
  const tab = await shownTab(app, view, "personal", url);

  await view.click("사용량");
  const page = view.doc.body;
  const read = "내장 브라우저의 선택 금액 읽기";
  await view.button(read);
  assert.deepEqual(sent, [], "opening the usage page reads nothing");

  reply = () => ({ service: "Sample Billing", value: "12.00", unit: "USD" });
  await view.click(read);
  const result = await view.find(
    () => [...page.querySelectorAll("output")].find((o) => o.textContent.includes("12.00")),
    "amount",
  );
  assert.equal(result.textContent, "Sample Billing · 12.00 USD");
  const request = { organization: "personal", action: { kind: "readBrowser", tab } };
  assert.deepEqual(sent, [request]);
  const recorded = () =>
    app.backend.invoke("usage_balances", { organization: "personal", action: { kind: "list" } });
  assert.deepEqual(await recorded(), [], "reading alone saves nothing");
  await view.click("이 금액 저장");
  await view.find(() => page.textContent.includes("서비스 잔액에 저장했어요."), "saved");
  assert.deepEqual(await recorded(), [
    { service: "Sample Billing", value: "12.00", unit: "USD", binding: null },
  ]);

  reply = () => null;
  await view.click(read);
  await view.find(() => page.textContent.includes("도착한 값이 없어요."), "empty read");
  assert.ok(!page.querySelector('.provider-balances [role="alert"]'));

  reply = () => {
    throw Error("Select an amount on a supported billing page first.");
  };
  await view.click(read);
  const alert = await view.find(
    () => page.querySelector('.provider-balances [role="alert"]'),
    "read error",
  );
  assert.match(alert.textContent, /^금액을 읽지 못했어요\./);
  assert.doesNotMatch(alert.textContent, /[A-Za-z]{4,}/, "no raw host text");
  assert.ok(!page.textContent.includes("이 금액 저장"), "a failed read offers nothing to save");
  assert.deepEqual(sent, [request, request, request]);
  assert.equal((await recorded()).length, 1);
});
