import assert from "node:assert/strict";
import { test } from "node:test";
import { serviceBundle } from "../src/features/artifacts/author.ts";

test("service connector bundles declare the credential header their service adapter needs", () => {
  assert.deepEqual(serviceBundle("figma").manifest.auth, { header: "X-Figma-Token" });
  for (const id of ["slack", "notion", "telegram", "google-calendar"] as const)
    assert.equal(serviceBundle(id).manifest.auth, undefined, id);
});
