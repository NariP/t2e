import assert from "node:assert/strict";
import test from "node:test";
import { hasDeploymentActivity, isDeploymentActivity } from "../src/lib/deployment-activity.ts";

test("a conversation mounts the deployment card only when a tool result is a deployment activity", () => {
  for (const action of ["deployments", "cloud_builds", "github_actions", "cloud_releases"]) {
    const text = `T2E · ${action}`;
    assert.equal(isDeploymentActivity(text), true, action);
    assert.equal(hasDeploymentActivity({ activities: [{ text }] }), true, action);
  }
  assert.equal(isDeploymentActivity("T2E · browser"), false);
  const without = [undefined, { activities: [] }, { activities: [{ text: "T2E · browser" }] }];
  for (const session of without) assert.equal(hasDeploymentActivity(session), false);
});
