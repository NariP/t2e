import assert from "node:assert/strict";
import test from "node:test";
import { scopeDeployments } from "../src/lib/deployment-scope.ts";
const snapshot = {
  account: { id: "company" },
  target: "",
  rows: [
    { id: "1", name: "widget-platform", url: "" },
    { id: "2", name: "other-app", url: "" },
  ],
  deploymentLinks: [
    { id: "a", label: "Widget", host: "widget.test", github: { repo: "acme/widget-platform" } },
    { id: "b", label: "Other", host: "other.test" },
  ],
};
test("conversation scope filters rows, linked servers and counts source together", () => {
  const context: any = {
    project: { name: "Acme", path: "/acme" },
    session: {
      title: "계약",
      messages: [],
      activities: [
        {
          text: "Bash",
          detail: JSON.stringify({ command: "cd /acme/widget-platform && pnpm build" }),
        },
      ],
    },
  };
  const [result] = scopeDeployments([snapshot], context);
  assert.deepEqual(
    result.rows.map((r) => r.id),
    ["1"],
  );
  assert.deepEqual(
    result.deploymentLinks?.map((r) => r.id),
    ["a"],
  );
  assert.equal(scopeDeployments([snapshot], {}).length, 0);
  assert.equal(snapshot.rows.length, 2);
});
test("account-wide results do not make unrelated projects relevant; exact target does", () => {
  const session: any = {
    messages: [],
    activities: [
      {
        text: "T2E · deployments",
        detail: JSON.stringify({
          event: "t2e-tool",
          result: { value: { accounts: [snapshot] } },
        }),
      },
    ],
  };
  assert.equal(scopeDeployments([snapshot], { session }).length, 0);
  session.activities.push({
    text: "T2E · github_actions",
    detail: JSON.stringify({
      event: "t2e-tool",
      result: { value: { account: { id: "company" }, repo: "1" } },
    }),
  });
  assert.deepEqual(
    scopeDeployments([snapshot], { session })[0].rows.map((r) => r.id),
    ["1"],
  );
  assert.equal(
    scopeDeployments([{ ...snapshot, account: { id: "personal" } }], { session }).length,
    0,
  );
});
