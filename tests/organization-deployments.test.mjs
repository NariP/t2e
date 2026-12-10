import assert from "node:assert/strict";
import test from "node:test";
import { deploymentConnector } from "../src/features/deployments/connectors.ts";
test("deployment targets select only supported provider operations and preserve org-independent package identity", () => {
  const build = deploymentConnector("build", "studio-project", "global");
  assert.equal(build.manifest.baseUrl, "https://cloudbuild.googleapis.com");
  assert.deepEqual(
    build.manifest.actions.map((a) => a.id),
    ["status", "approve", "reject"],
  );
  assert.equal(
    build.manifest.actions[0].path,
    "/v1/projects/studio-project/locations/global/builds",
  );
  assert.throws(() => deploymentConnector("actions", "x/../../private", ""));
  assert.throws(() => deploymentConnector("run", "p", "https://unrelated.invalid"));
});
