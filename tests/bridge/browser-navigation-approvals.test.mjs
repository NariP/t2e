import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  isMutatingAppTool,
  isSafeBrowserNavigation,
  needsAppToolApproval,
  offer,
} from "../../integrations/agent-bridge/app-tools.ts";
import { classifyAppTool, resetGrants } from "../../integrations/agent-bridge/risk.ts";

const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);

test("F01-05 http(s) link open and browser navigation skip ask approval without disabling readOnly, reading a page needs none and outward steps always ask", () => {
  offer(
    declared.map((tool) => tool.name),
    declared,
  );
  resetGrants();
  const safeCalls = [
    ["open_links", { urls: ["https://example.com/pr/1", "http://127.0.0.1:3000"] }],
    ["browser", { action: "open", url: "https://example.com" }],
    ["browser", { action: "navigate", url: "https://example.com/next", tabId: "t1" }],
    ["browser", { action: "reload", tabId: "t1" }],
    ["browser", { action: "scroll", tabId: "t1", direction: "down" }],
    ["browser", { action: "close", tabId: "t1" }],
    ["chrome_profile", { action: "open", url: "https://example.com" }],
    ["browser_control", { action: "open", url: "https://example.com" }],
    ["browser_control", { action: "navigate", url: "https://example.com/2" }],
    ["browser_control", { action: "finish_tab", tabId: "t1" }],
  ];
  for (const [action, input] of safeCalls) {
    assert.equal(isSafeBrowserNavigation(action, input), true, `${action} ${input.action ?? ""}`);
    assert.equal(needsAppToolApproval(action, input), false, `${action} ${input.action ?? ""}`);
    assert.equal(isMutatingAppTool(action, input), true, `${action} still blocked in readOnly`);
  }

  const gatedCalls = [
    ["open_links", { urls: ["javascript:alert(1)"] }],
    ["browser", { action: "navigate", url: "file:///etc/passwd" }],
    ["browser", { action: "login_fill" }],
    ["browser", { action: "autofill" }],
    ["chrome_profile", { action: "revoke" }],
    ["browser_control", { action: "publish" }],
    ["browser_control", { action: "upload" }],
    ["browser_control", { action: "evaluate" }],
    ["browser_control", { action: "execute", steps: [{ op: "click" }] }],
  ];
  for (const [action, input] of gatedCalls) {
    assert.equal(needsAppToolApproval(action, input), true, `${action} ${input.action ?? ""}`);
  }

  const asks = (action) => needsAppToolApproval("browser_control", { action });
  for (const action of [
    "status",
    "tabs",
    "snapshot",
    "find",
    "inspect",
    "read",
    "screen",
    "open",
    "navigate",
    "close",
    "finish_tab",
  ])
    assert.equal(asks(action), false, action);
  for (const action of ["execute", "upload", "evaluate", "publish"])
    assert.equal(asks(action), true, action);
  const risk = (input) => classifyAppTool("browser_control", input);
  assert.equal(risk({ action: "execute", steps: [{ op: "click" }] }).risk, "low");
  for (const input of [
    { action: "publish" },
    { action: "evaluate" },
    { action: "upload" },
    { action: "execute", steps: [{ op: "click" }, { op: "choose_files" }] },
  ])
    assert.equal(risk(input).risk, "high", input.action);
  assert.equal(risk({ action: "publish" }).ask, "publish");
});
