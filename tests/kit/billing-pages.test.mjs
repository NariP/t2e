import assert from "node:assert/strict";
import { test } from "node:test";
import { selectedBalance } from "../../integrations/chrome-extension/billing-selection.mjs";

const pages = [{ service: "Example Cloud", host: "console.example.test", paths: ["/billing"] }];

test("F10-04 an amount is read only on a page the add-on declares", () => {
  assert.deepEqual(selectedBalance("https://console.example.test/billing/", "$12.50", pages), {
    service: "Example Cloud",
    value: "12.50",
    unit: "USD",
  });
  assert.equal(selectedBalance("https://console.example.test/keys", "$12.50", pages), null);
  assert.equal(selectedBalance("https://console.example.test/billing", "$12.50", []), null);
  assert.equal(selectedBalance("https://console.example.test/billing", "twelve", pages), null);
});
