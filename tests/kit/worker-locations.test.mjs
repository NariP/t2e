import assert from "node:assert/strict";
import test from "node:test";
import {
  afterSubmit,
  locationOptions,
  requestToken,
} from "../../src/features/jobs/worker-policy.ts";
test("AC-21/22 a one-off server selection preserves the Mac default and browser tasks stay on this Mac", () => {
  const mac = {
    id: "mac",
    name: "Mac",
    capabilities: { journal: true, browser: true, github: false },
  };
  const server = {
    id: "server",
    name: "Fixture",
    capabilities: { journal: true, browser: false, github: true },
  };
  assert.deepEqual(
    locationOptions([mac, server], "record").map((x) => x.id),
    ["mac", "server"],
  );
  assert.deepEqual(
    locationOptions([mac, server], "browserSite").map((x) => x.id),
    ["mac"],
  );
  assert.deepEqual(
    locationOptions([mac, server], "githubAccount").map((x) => x.id),
    ["server"],
  );
  assert.equal(afterSubmit("server", "once"), "mac");
  assert.equal(afterSubmit("server", "routine"), "server");
});
test("same job draft retries with the same id until its acceptance is observed", async () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, v) => values.set(key, v),
    removeItem: (key) => values.delete(key),
  };
  const a = await requestToken(storage, ["a", "mac", "note"]);
  const b = await requestToken(storage, ["a", "mac", "note"]);
  assert.equal(a.id, b.id);
  b.accepted();
  const c = await requestToken(storage, ["a", "mac", "note"]);
  assert.notEqual(c.id, b.id);
  assert.notEqual(c.id, (await requestToken(storage, ["a", "remote", "note"])).id);
});
