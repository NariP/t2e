import assert from "node:assert/strict";
import { test } from "node:test";
import { safeBrowserError } from "../../integrations/browser-engine/src/browser-errors.mjs";

test("protocol error does not leak script or form values", () => {
  const text = safeBrowserError(
    new Error(
      "Protocol error (Runtime.evaluate): Cannot find context with specified id; SECRET_USER_INPUT https://private.example/?token=secret",
    ),
  );
  assert.ok(text.includes("document_changed"));
  assert.match(text, /Read the same tab again/);
  assert.ok(text.includes("Runtime.evaluate"));
  assert.ok(!text.includes("SECRET"));
  assert.ok(!text.includes("private.example"));
});

test("registration and attach have distinct recovery", () => {
  assert.ok(
    safeBrowserError(new Error("Created tab target is not available")).includes("target_pending"),
  );
  assert.ok(
    safeBrowserError(new Error("Another debugger is already attached")).includes("debugger_busy"),
  );
});
