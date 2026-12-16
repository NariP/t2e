import assert from "node:assert/strict";
import test from "node:test";
import { inspectCommandRoutes } from "../../scripts/desktop-commands.mjs";

const inspection = inspectCommandRoutes();

test("every desktop UI call reaches a registered native command or an explicit adapter", async () => {
  const { routes, unresolved, incomplete } = await inspection;
  assert.deepEqual(unresolved, []);
  assert.deepEqual(incomplete, []);
  assert.deepEqual(
    routes.filter((route) => !route.target).map((route) => route.name),
    [],
  );
});

test("the audit includes direct, polled, conditional and forwarded commands", async () => {
  const { routes } = await inspection;
  const sites = (name) =>
    routes.filter((route) => route.name === name).flatMap((route) => route.sites);
  for (const [id, file] of [
    ["read_app_data", "main.tsx"],
    ["read_app_data", "lib/records.ts"],
    ["submit_followup", "components/remote-app.tsx"],
    ["prioritize_followup", "components/followup-controls.tsx"],
    ["gh_login_start", "features/organizations/GitHubLogin.tsx"],
    ["gh_login_cancel", "features/organizations/GitHubLogin.tsx"],
    ["gh_login_open", "features/organizations/GitHubLogin.tsx"],
    ["chrome_pair_start", "features/onboarding/bridge.ts"],
  ])
    assert.ok(
      sites(id).some((site) => site.includes(file)),
      id,
    );
});
