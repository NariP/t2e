import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the default Vite entry builds the original desktop and remote renderers", async () => {
  const root = await readFile(new URL("../../vite.config.ts", import.meta.url), "utf8");
  assert.match(root, /desktop-ui\/vite.config/);
  const app = await readFile(new URL("../../desktop-ui/src/App.tsx", import.meta.url), "utf8");
  for (const component of [
    "RailBots",
    "ImportantNoticeBadge",
    "Workbench",
    "ProjectDesk",
    "BotsPanel",
    "BrowserWorkspace",
    "JournalPanel",
    "DeploymentDashboard",
  ]) {
    assert.ok(app.includes(component), component);
  }
});

test("the packaged host registers the project engine-status command", async () => {
  const main = await readFile(new URL("../../src-tauri/src/main.rs", import.meta.url), "utf8");
  assert.ok(/::engines_status,/.test(main));
});
