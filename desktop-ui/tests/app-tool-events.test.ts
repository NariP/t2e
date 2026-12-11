import assert from "node:assert/strict";
import test from "node:test";
import { isOpenablePanel } from "../src/lib/open-panel.ts";

test("isOpenablePanel accepts built-in, extended and installed addon panels and rejects invalid ids", () => {
  for (const id of [
    "terminal",
    "vault-add",
    "vault-import",
    "vault-transfer",
    "figma-login",
    "gmail",
    "google-calendar",
    "simulator",
    "mcp",
    "remote-control",
    "status",
    "tasks",
    "bot",
    "addon:demo:board",
  ]) {
    assert.equal(isOpenablePanel(id), true, `${id} should be openable`);
  }
  for (const bad of ["", "unknown", "addon:", "addon:only", "addon:a:b:c", null, 42]) {
    assert.equal(isOpenablePanel(bad), false, `${String(bad)} should not be openable`);
  }
});
