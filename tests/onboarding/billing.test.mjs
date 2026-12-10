import assert from "node:assert/strict";
import test from "node:test";
import { selectedBalance } from "../../integrations/chrome-extension/billing-selection.mjs";
const url = "https://platform.openai.com/settings/organization/billing/overview";
test("billing console extracts only a single selected currency amount on supported pages", () => {
  assert.deepEqual(selectedBalance(url, "$1,250.50"), {
    service: "OpenAI",
    value: "1250.50",
    unit: "USD",
  });
  assert.deepEqual(selectedBalance("https://console.anthropic.com/settings/billing", "17.52 EUR"), {
    service: "Anthropic",
    value: "17.52",
    unit: "EUR",
  });
  for (const bad of [
    "4111111111111111",
    "USD 4111111111111111",
    "Balance $1.00 expiry 05/29",
    "My login token",
    "€10.2 $4",
  ])
    assert.equal(selectedBalance(url, bad), null);
  for (const bad of [
    "https://platform.openai.com.evil.invalid/settings/organization/billing",
    "https://platform.openai.com/settings/organization/api-keys",
    "https://evil@platform.openai.com/settings/organization/billing",
  ])
    assert.equal(selectedBalance(bad, "$17.00"), null);
});

test("only an installed console can request a selection; saving requires a separate click", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const { buildDesktop, mountDesktop } = await import("../desktop/dom-fixture.mjs");
  const { makeWorkspaceHost } = await import("../desktop/fixture-host.mjs");
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: {
      runner: "codex",
      language: "en",
      guideFinished: true,
      chrome: { personal: [{ id: "work-profile", name: "Work" }] },
    },
  });
  const manifest = JSON.parse(await readFile("addons/billing-console/artifact.json", "utf8"));
  const panel = JSON.parse(await readFile("addons/billing-console/panels/balance.json", "utf8"));
  const code = await buildDesktop();
  const before = mountDesktop(code, host);
  t.after(before.close);
  await before.button("Workspace");
  assert.equal(before.doc.querySelector('[aria-label="Installed add-ons"]'), null);
  before.close();
  await host.invoke("artifact_library", {
    request: {
      op: "install",
      context: null,
      origin: "local:reviewed-billing",
      bundle: { manifest, files: { "panels/balance.json": panel } },
    },
  });
  const called = [];
  const opened = [];
  const ui = mountDesktop(code, {
    invoke: (cmd, args) => {
      if (cmd === "browser_control") {
        if (args.request.kind === "show") opened.push(args.request);
        return Promise.resolve(null);
      }
      if (cmd === "billing_selection") {
        called.push(args);
        assert.equal(args.organization, "personal");
        if (args.action.kind === "readBrowser") {
          assert.equal(opened.at(-1).org, args.organization);
          assert.equal(opened.at(-1).url, url);
          assert.equal(opened.at(-1).tab, args.action.tab);
          return Promise.resolve(selectedBalance(url, "$8.50"));
        }
        return Promise.resolve(
          args.action.kind === "readChrome"
            ? { service: "OpenAI", value: "19.25", unit: "USD" }
            : null,
        );
      }
      return host.invoke(cmd, args);
    },
  });
  t.after(ui.close);
  ui.doc.defaultView.HTMLElement.prototype.getBoundingClientRect = () => ({
    top: 130,
    left: 220,
    bottom: 420,
    right: 660,
    width: 440,
    height: 290,
    x: 220,
    y: 130,
  });
  await ui.click("Billing console");
  await ui.find(() => ui.doc.querySelector('option[value="personal"]'), "organization");
  await ui.field("Billing organization", "personal");
  await ui.find(() => ui.doc.querySelector('option[value="work-profile"]'), "paired profile");
  await ui.field("Paired Chrome profile", "work-profile");
  await ui.click("Request Chrome selection");
  await ui.click("Read selected balance");
  await ui.button("Save this amount");
  assert.equal(
    (await host.invoke("usage_balances", { organization: "personal", action: { kind: "list" } }))
      .length,
    0,
  );
  await ui.click("Save this amount");
  await ui.find(
    () => ui.doc.body.textContent.includes("Saved to service balances"),
    "saved balance",
  );
  assert.equal(
    (await host.invoke("usage_balances", { organization: "personal", action: { kind: "list" } }))[0]
      .value,
    "19.25",
  );
  assert.deepEqual(
    called.map((v) => v.action.kind),
    ["prepareChrome", "readChrome"],
  );
  await ui.click("Browser");
  await ui.field("Website address", url);
  await ui.click("New tab");
  await ui.find(() => opened.some((r) => r.url === url), "reviewed billing tab");
  await ui.click("Billing console");
  await ui.click("Read selection from in-app browser");
  await ui.find(() => ui.doc.body.textContent.includes("8.50 USD"), "native selected amount");
  assert.equal(
    (await host.invoke("usage_balances", { organization: "personal", action: { kind: "list" } }))[0]
      .value,
    "19.25",
  );
  await ui.click("Save this amount");
  await ui.find(
    () => ui.doc.body.textContent.includes("Saved to service balances"),
    "saved in-app balance",
  );
  assert.equal(
    (await host.invoke("usage_balances", { organization: "personal", action: { kind: "list" } }))[0]
      .value,
    "8.50",
  );
});

test("Chrome sends only amount, currency and provider after an explicit reviewed main-document selection in a paired unpaused profile", async () => {
  const { attachBillingMenu } = await import(
    "../../integrations/chrome-extension/billing-menu.mjs"
  );
  const callbacks = {};
  const saved = [];
  let menu;
  let paused = false;
  const on = (key) => ({
    addListener: (callback) => {
      callbacks[key] = callback;
    },
  });
  attachBillingMenu({
    runtime: {
      onInstalled: on("install"),
      sendNativeMessage: async (host, packet) => saved.push({ host, packet }),
    },
    contextMenus: {
      create: (config) => {
        menu = config;
      },
      onClicked: on("click"),
    },
    storage: { local: { get: async () => ({ token: "synthetic-only", paused }) } },
  });
  callbacks.install();
  assert.deepEqual(menu.contexts, ["selection"]);
  const select = (source, text, frameId = 0) =>
    callbacks.click({ menuItemId: menu.id, pageUrl: source, selectionText: text, frameId });
  select("https://example.invalid/settings/organization/billing", "$19.25");
  select(url, "$19.25", 3);
  select(url, "$19.25 contains unrelated text");
  paused = true;
  select(url, "$8.00");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(saved.length, 0);
  paused = false;
  select(url, "$19.25");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].packet.amount, { service: "OpenAI", value: "19.25", unit: "USD" });
  assert.equal("pageUrl" in saved[0].packet, false);
  assert.equal("selectionText" in saved[0].packet, false);
});
