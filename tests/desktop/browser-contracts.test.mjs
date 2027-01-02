import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("a background webview never hides the active tab or takes focus", () => {
  const source = readFileSync("src-tauri/src/browser/mod.rs", "utf8")
    .split("fn display(")[1]
    .split("\n}")[0];
  assert.match(source, /if !hidden\s*\{\s*hide\(app\)\?;/);
  assert.match(source, /\.focused\(!hidden\)/);
});
