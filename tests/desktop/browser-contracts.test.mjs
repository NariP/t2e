import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("a background webview never hides the active tab or takes focus", () => {
  const source = readFileSync("src-tauri/src/browser/mod.rs", "utf8")
    .split("fn display(")[1]
    .split("\n}")[0];
  assert.match(source, /if !hidden\s*\{\s*hide\(app\)\?;/);
  assert.match(source, /\.focused\(!hidden\)/);
});

test("attachment and publishing guidance points at connected Chrome", () => {
  const card = readFileSync("desktop-ui/src/features/browser/RequestCard.tsx", "utf8");
  const tools = readFileSync("integrations/agent-bridge/app-tools.ts", "utf8");
  assert.match(card, /연결된 Chrome/);
  assert.doesNotMatch(card, /페이지 동작 검토|Review page actions/);
  assert.doesNotMatch(tools, /confirms publication in the side panel/);
  assert.equal(existsSync("desktop-ui/src/features/browser/PageActions.tsx"), false);
});

test("the retired native-controls package is not distributed or callable", () => {
  const catalog = JSON.parse(readFileSync("marketplace/recommended.json", "utf8"));
  assert.ok(
    !catalog.packages.some((entry) => entry.packageId === "65a68d91-4297-429a-b937-17eae5ab293f"),
  );
  assert.equal(existsSync("addons/native-controls/artifact.json"), false);
  for (const path of ["src-tauri/src/main.rs", "src-tauri/examples/workspace-fixture.rs"])
    assert.doesNotMatch(readFileSync(path, "utf8"), /\bnative_control\b/);
});
