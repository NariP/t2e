import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifyAppTool,
  classifyFileWrite,
  resetGrants,
} from "../../integrations/agent-bridge/risk.ts";

test("guarded app tool risk catches settings mutations, journal_delete, script_save and browser evaluate without outward bypass", () => {
  resetGrants();
  assert.equal(classifyAppTool("settings", {}).risk, "low");
  assert.equal(
    classifyAppTool("settings", { changes: [{ key: "ui.theme", value: "dark" }] }).risk,
    "high",
  );
  assert.equal(
    classifyAppTool("settings", { changes: [{ key: "remote.enabled", value: "on" }] }).risk,
    "low",
  );
  assert.equal(classifyAppTool("journal_delete", { id: 1 }).risk, "high");
  assert.equal(classifyAppTool("script_save", { name: "x" }).risk, "high");
  assert.equal(classifyAppTool("playwright_browser", { action: "evaluate" }).risk, "high");
  assert.equal(classifyAppTool("playwright_browser", { action: "publish" }).risk, "high");
  const allowedPublish = classifyAppTool(
    "playwright_browser",
    { action: "publish" },
    { allowed: ["publish"] },
  );
  assert.equal(allowedPublish.risk, "low");
  assert.equal(allowedPublish.ask, "publish");
});

test("background_run inspects the package.json script body instead of only the script name", () => {
  const dir = mkdtempSync(join(tmpdir(), "t2e-risk-"));
  try {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          deploy: "git push origin main",
          lint: "echo ok",
        },
      }),
    );
    assert.equal(
      classifyAppTool("background_run", { command: "deploy" }, { cwd: dir }).risk,
      "high",
    );
    assert.equal(classifyAppTool("background_run", { command: "lint" }, { cwd: dir }).risk, "low");
    assert.equal(
      classifyAppTool("background_run", { command: "git push origin main" }, { cwd: dir }).risk,
      "high",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("guarded classifies memory deletion as destructive", () => {
  const risk = classifyAppTool("memory_delete", { id: 1 });
  assert.equal(risk.risk, "high");
  assert.equal(risk.destroy, true);
});

test("Chrome profile operations follow browser risks and existing publication grants", () => {
  resetGrants();
  const publish = classifyAppTool("chrome_profile", { action: "publish" });
  assert.equal(publish.risk, "high");
  assert.equal(publish.ask, "publish");
  assert.equal(
    classifyAppTool("chrome_profile", { action: "publish" }, { allowed: ["publish"] }).risk,
    "low",
  );
  for (const action of ["evaluate", "upload"]) {
    assert.equal(classifyAppTool("chrome_profile", { action }).risk, "high");
  }
  for (const action of ["open", "tabs"]) {
    assert.equal(classifyAppTool("chrome_profile", { action }).risk, "low");
  }
});

test("terminal commands retain their full risk unless explicitly classified as outward only", () => {
  for (const input of [
    { action: "open", envSecrets: ["fixture"] },
    { action: "write", text: "python3 /tmp/read.py\n" },
    { action: "close", id: "t1" },
  ]) {
    assert.equal(classifyAppTool("terminal", input, { outward: true }).risk, "low");
    assert.equal(classifyAppTool("terminal", input).risk, "low");
  }
  const push = { action: "write", text: "git push origin main\n" };
  assert.equal(classifyAppTool("terminal", push, { outward: true }).risk, "low");
  assert.equal(classifyAppTool("terminal", push).risk, "high");
});

test("a delegated task writes in its bot's folder without asking but not beside it", () => {
  const options = { workDirs: ["/profile/agent-home/bot"] };
  const risk = (path) => classifyFileWrite(path, "/work/app", options).risk;
  assert.equal(risk("/profile/agent-home/bot/plan.md"), "low");
  assert.equal(risk("/profile/agent-home/bot/../other/plan.md"), "high");
  assert.equal(risk("/profile/agent-home/bot-2/plan.md"), "high");
});
