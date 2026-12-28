import assert from "node:assert/strict";
import { test } from "node:test";
import { serviceBundle } from "../src/features/artifacts/author.ts";

test("service connector bundles declare the credential header their service adapter needs", () => {
  assert.deepEqual(serviceBundle("figma").manifest.auth, { header: "X-Figma-Token" });
  for (const id of ["slack", "notion", "telegram", "google-calendar"] as const)
    assert.equal(serviceBundle(id).manifest.auth, undefined, id);
});

test("each resource connector names its declared service and keeps its package, address and action", () => {
  const expected = {
    githubResources: ["github", "GitHub repositories", "https://api.github.com", "/user/repos"],
    gcpResources: [
      "gcp",
      "GCP projects",
      "https://cloudresourcemanager.googleapis.com",
      "/v1/projects",
    ],
    vercelResources: ["vercel", "Vercel projects", "https://api.vercel.com", "/v9/projects"],
    oracleResources: ["oracle", "Oracle compartments", "https://cloud.oracle.com", "/compartments"],
    sentryResources: ["sentry", "Sentry projects", "https://sentry.io", "/api/0/organizations"],
    clarityResources: [
      "clarity",
      "Clarity insights",
      "https://www.clarity.ms",
      "/export-data/api/v1/project-live-insights",
    ],
  } as const;
  for (const id of Object.keys(expected) as (keyof typeof expected)[]) {
    const [action, name, baseUrl, path] = expected[id];
    assert.deepEqual(serviceBundle(id), {
      files: {},
      manifest: {
        schemaVersion: 1,
        kind: "connector",
        packageId: `resources-${action}`,
        name,
        version: "1.0.0",
        requiresAuth: true,
        service: `${action}-resources`,
        baseUrl,
        actions: [{ id: action, title: "List resources", operation: "read", path }],
      },
    });
  }
});
