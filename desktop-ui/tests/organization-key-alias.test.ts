import assert from "node:assert/strict";
import test from "node:test";
import { type Directory, emptyDirectory } from "../src/features/organizations/policy.ts";
import { makeRepository } from "../src/features/organizations/repository.ts";

test("legacy connector organization settings are read while future writes use org", async () => {
  const base = emptyDirectory();
  const legacy = {
    ...base,
    connectorBindings: [
      {
        organization: "personal",
        connectorId: "fixture",
        origin: "https://example.invalid",
        service: "fixture",
      },
    ],
  };
  let written: Directory | undefined;
  const repository = makeRepository({
    read: async () => legacy,
    write: async (value) => {
      written = value;
    },
  });
  const current = await repository.read();
  const binding = current.connectorBindings?.[0];
  assert.equal(binding?.org, "personal");
  assert.ok(binding && !("organization" in binding));
  await repository.update((value) => ({ ...value, current: "personal" }));
  assert.deepEqual(written?.connectorBindings, current.connectorBindings);
  assert.equal(legacy.connectorBindings[0]?.organization, "personal");
});
