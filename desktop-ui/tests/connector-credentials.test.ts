import assert from "node:assert/strict";
import { test } from "node:test";
import { type Manifest, serviceBundle } from "../src/features/artifacts/author.ts";

test("service connector bundles declare the credential header their service adapter needs", () => {
  const polish: Manifest = {
    schemaVersion: 1,
    packageId: "fixture-polish",
    name: "Text editor",
    version: "1.0.0",
    kind: "connector",
    provider: "geminiText",
    baseUrl: "https://generativelanguage.googleapis.com",
    requiresAuth: true,
    auth: { header: "x-goog-api-key" },
    actions: [
      {
        id: "polish",
        title: "Edit",
        operation: "create",
        path: "/v1beta/models/gemini-3.8-flash:generateContent",
      },
    ],
  };
  assert.deepEqual(polish.auth, { header: "x-goog-api-key" });
  assert.deepEqual(serviceBundle("figma").manifest.auth, { header: "X-Figma-Token" });
  for (const id of ["slack", "notion", "telegram", "googleCalendar"] as const)
    assert.equal(serviceBundle(id).manifest.auth, undefined, id);
});
