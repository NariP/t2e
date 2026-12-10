import assert from "node:assert/strict";
import test from "node:test";
import { hasDeploymentActivity, isDeploymentActivity } from "../src/lib/deployment-activity.ts";

test("a lone Vercel/Oracle tool result mounts a deployment card", () => {
  assert.equal(hasDeploymentActivity({ activities: [{ text: "T2E · cloud_releases" }] }), true);
});
test("all deployment providers share the same activity gate", () => {
  for (const action of ["deployments", "cloud_builds", "github_actions", "cloud_releases"])
    assert.equal(isDeploymentActivity(`T2E · ${action}`), true);
});
test("empty sessions and unrelated tools do not mount a card", () => {
  assert.equal(hasDeploymentActivity(), false);
  assert.equal(hasDeploymentActivity({ activities: [] }), false);
  assert.equal(hasDeploymentActivity({ activities: [{ text: "T2E · browser" }] }), false);
});
