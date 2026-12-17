import assert from "node:assert/strict";
import { test } from "node:test";
import { createProfileTab } from "../../integrations/browser-engine/src/profile-tabs.mjs";

test("uncertain creation never retries", async () => {
  const calls = [];
  const cdp = {
    send: async (...args) => {
      calls.push(args);
      throw new Error("operation timed out");
    },
  };
  await assert.rejects(createProfileTab(cdp, "p", []), /timed out/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "Target.createTarget");
});
