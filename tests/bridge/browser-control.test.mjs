import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  description,
  needsAppToolApproval,
  offer,
  toolHelp,
} from "../../integrations/agent-bridge/app-tools.ts";
import { BrowserLearningBatch } from "../../integrations/agent-bridge/browser-learning.ts";
import { classifyAppTool, resetGrants } from "../../integrations/agent-bridge/risk.ts";

const declared = JSON.parse(
  readFileSync(new URL("../../src-tauri/declarations/core-tools.json", import.meta.url), "utf8"),
);
const names = declared.map((tool) => tool.name);

test("F07-07 agents are sent to the connected Chrome when a login or the in-app browser stops them", () => {
  offer(names, declared);
  const { instructions, guide } = toolHelp("browser_control");
  assert.equal(guide, "web");
  for (const action of ["snapshot", "execute", "publication_status", "close_group"])
    assert.ok(instructions.includes(action), action);
  const web = toolHelp("web").instructions;
  assert.match(web, /unsupported browser notice, use browser_control/);
  assert.match(description(), /existing Chrome login use browser_control/);
  offer(names, declared, true);
  assert.equal(toolHelp("browser_control").instructions, undefined);
  assert.doesNotMatch(toolHelp("web").instructions, /browser_control/);
  offer(names, declared);
});

test("F07-07 reading a page needs no approval and outward steps always do", () => {
  resetGrants();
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
    assert.equal(needsAppToolApproval("browser_control", { action }), false, action);
  for (const action of ["execute", "upload", "evaluate", "publish"])
    assert.equal(needsAppToolApproval("browser_control", { action }), true, action);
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

test("F07-07 a run flushes learned steps per organization and closes its tabs only when finished", async () => {
  const batch = new BrowserLearningBatch();
  assert.deepEqual(batch.observe("browser", { org: "mint" }), { org: "mint" });
  const first = batch.observe("browser_control", { action: "tabs" });
  const second = batch.observe("browser_control", { action: "tabs", org: "mint" });
  assert.equal(first.learningBatchId, second.learningBatchId);
  const sent = [];
  const request = async (tool, input) => {
    sent.push([tool, input.action, input.org]);
    return {};
  };
  await batch.finish("completed", request);
  await batch.finish("completed", request);
  const done = { status: "completed", evidence: ["seen"], remaining: [] };
  await batch.closeFinishedTabs("completed", { ...done, remaining: ["more"] }, request);
  await batch.closeFinishedTabs("failed", done, request);
  assert.deepEqual(sent, [
    ["browser_control", "learning_flush", undefined],
    ["browser_control", "learning_flush", "mint"],
  ]);
  await batch.closeFinishedTabs("completed", done, request);
  assert.deepEqual(sent.slice(2), [
    ["browser_control", "finish_session", undefined],
    ["browser_control", "finish_session", "mint"],
  ]);
});

test("login verification uses a private single-use card without a financial grant", () => {
  offer(names, declared);
  const { instructions } = toolHelp("ask_secret");
  assert.match(instructions, /Never ask for it in chat/);
  assert.match(instructions, /separate approval/);
  assert.match(instructions, /vault login/);
  assert.match(toolHelp("web").instructions, /ask_secret/);
  assert.ok(!names.includes("ask_code"));
});
