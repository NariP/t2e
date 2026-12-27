import assert from "node:assert/strict";
import { test } from "node:test";
import { moreInDashboard } from "../src/components/deployment-dashboard-policy.ts";
import { textFor } from "../src/lib/translation.ts";

test("the chat deployment card says how many more connections the dashboard holds, in both languages", () => {
  assert.equal(moreInDashboard(textFor("en"), 1), "1 more connection is in the dashboard.");
  assert.equal(moreInDashboard(textFor("en"), 4), "4 more connections are in the dashboard.");
  assert.equal(moreInDashboard(textFor("ko"), 1), "나머지 1개 연결은 대시보드에서 확인하세요.");
  assert.equal(moreInDashboard(textFor("ko"), 4), "나머지 4개 연결은 대시보드에서 확인하세요.");
});
